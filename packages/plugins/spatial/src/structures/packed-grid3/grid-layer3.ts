import { assert } from '@dark-star/ecs';
import type { EntityId } from '@dark-star/ecs';

import type {
	SpatialBatches,
	SpatialCategoryColumns,
	SpatialPage,
	SpatialPages
} from '../../index-sources/spatial-source';
import { QuerySpatialPage, QuerySpatialPages } from '../../index-sources/query-spatial-pages';
import { SpatialMask } from '../../spatial-category';
import { ShapeBounds3 } from '../../spatial3/shape-bounds3';
import type { Bounds3Columns } from '../../spatial3/bounds3';
import {
	canPatchGrid,
	applyGridCounts,
	GRID_ABSENT,
	gridEdits,
	patchGridCells,
	recordGridEdit
} from './grid-edits3';
import { GridCellMasks3 } from './grid-cell-masks3';
import {
	allocateGridBuffer,
	gridCapacity,
	gridMemberships,
	gridPages,
	gridRows,
	GRID_COMPACT_ROWS,
	GRID_OVERFLOW,
	GRID_ROW_STRIDE,
	INT32_MAX
} from './grid-storage3';
import type { GridRegion3, GridPages3, GridRows3 } from './grid-storage3';

/** @internal Maximum simultaneous collection regions per layer. */
export const GRID_MAX_PARTITIONS = 16;
const ROWS_PER_PARTITION = 32_768;
const MAX_CELLS_PER_ENTRY = 64;
const PARALLEL_REVISION_PAGES = 256;

const PageChange = {
	Membership: 1,
	Bounds: 2,
	Category: 4,
	All: 7
} as const;

/** A full repack wins if any partition cannot supply an exact edit list. */
const MembershipChange = {
	None: 0,
	Patch: 1,
	Repack: 2
} as const;

const CountPlan = {
	Required: 1,
	Fused: 2,
	CheckRevisions: 4
} as const;

const Header = {
	Rows: 0,
	Pages: 1,
	Partitions: 2,
	Collect: 3,
	Build: 4,
	PageAware: 5,
	Changed: 6,
	Rebuild: 7,
	Overflow: 8,
	Patch: 9,
	AnyMask: 10,
	AllMask: 11,
	HasZeroMask: 12
} as const;

/**
 * Shared maintenance plan. Main writes the page and partition ranges during
 * preparation, workers write their own changed flags and overflow counts, and
 * main assigns packed output offsets after collection has completed.
 */
interface GridPlan3 {
	/** Layer counts and maintenance flags addressed by Header. */
	readonly header: Uint32Array;
	/** Shared version of packed cell membership and category data. */
	readonly maskRevision: Float64Array;
	/** First source page of each partition, followed by the page-count sentinel. */
	readonly pageStarts: Uint32Array;
	/** First dense row owned by each partition. */
	readonly rowStarts: Uint32Array;
	/** Exclusive end row for each partition. */
	readonly rowEnds: Uint32Array;
	/** Partition indices selected for collection this pass. */
	readonly collectJobs: Uint32Array;
	/** Flags indicating whether a partition requires fresh counts and can fuse them into collection. */
	readonly recount: Uint8Array;
	/** Page changes observed by each worker, reduced on main after collection. */
	readonly pageChanges: Uint8Array;
	/** Partitions whose packed cell memberships changed after collection. */
	readonly changed: Uint8Array;
	/** Number of overflow entries owned by each partition. */
	readonly overflowCounts: Uint32Array;
	/** Exclusive output starts for partition overflow handles. */
	readonly overflowOffsets: Uint32Array;
	/** Inclusive occupied cell bounds, updated by merge. */
	readonly extent: Float64Array;
	/** Maximum entry spans used to conservatively cull cell envelopes. */
	readonly span: Uint8Array;
}

/**
 * Allocates reusable shared counters and work ranges for the layer's maintenance stages.
 *
 * @returns A zero-initialized work plan, ready to be published to workers.
 */
const gridPlan = (): GridPlan3 => ({
	header: new Uint32Array(allocateGridBuffer((Header.HasZeroMask + 1) * 4)),
	maskRevision: new Float64Array(allocateGridBuffer(8)),
	pageStarts: new Uint32Array(allocateGridBuffer((GRID_MAX_PARTITIONS + 1) * 4)),
	rowStarts: new Uint32Array(allocateGridBuffer(GRID_MAX_PARTITIONS * 4)),
	rowEnds: new Uint32Array(allocateGridBuffer(GRID_MAX_PARTITIONS * 4)),
	collectJobs: new Uint32Array(allocateGridBuffer(GRID_MAX_PARTITIONS * 4)),
	recount: new Uint8Array(allocateGridBuffer(GRID_MAX_PARTITIONS)),
	pageChanges: new Uint8Array(allocateGridBuffer(GRID_MAX_PARTITIONS)),
	changed: new Uint8Array(allocateGridBuffer(GRID_MAX_PARTITIONS)),
	overflowCounts: new Uint32Array(allocateGridBuffer(GRID_MAX_PARTITIONS * 4)),
	overflowOffsets: new Uint32Array(allocateGridBuffer(GRID_MAX_PARTITIONS * 4)),
	extent: new Float64Array(allocateGridBuffer(6 * 8)),
	span: new Uint8Array(allocateGridBuffer(3))
});

/**
 * @internal
 *
 * Shared-array view replacements emitted by one layer at initialization or when
 * storage grows. Ordinary maintenance writes directly into the existing arrays.
 */
export interface GridLayerChange3 {
	readonly plan?: GridPlan3;
	readonly rows?: GridRows3;
	readonly pages?: GridPages3;
	readonly offsets?: Uint32Array;
	readonly packed?: Uint32Array | Float64Array;
	readonly overflow?: Uint32Array;
	readonly edits?: { readonly index: number; readonly entries: Uint32Array };
	readonly partition?: {
		readonly index: number;
		readonly counts: Uint32Array;
		readonly cursors: Uint32Array;
	};
}

/** Point sources expose the same live coordinate column at both ends of each axis. */
const pointColumns = (bounds: Bounds3Columns): boolean =>
	bounds.minX === bounds.maxX && bounds.minY === bounds.maxY && bounds.minZ === bounds.maxZ;

/**
 * Determines whether the source coordinates can be copied into f32 columns
 * without losing precision.
 *
 * @param bounds - Source bound columns.
 * @returns Whether every coordinate column uses Float32Array storage.
 */
const usesFloat32 = (bounds: Bounds3Columns): boolean =>
	bounds.minX instanceof Float32Array &&
	bounds.minY instanceof Float32Array &&
	bounds.minZ instanceof Float32Array &&
	bounds.maxX instanceof Float32Array &&
	bounds.maxY instanceof Float32Array &&
	bounds.maxZ instanceof Float32Array;

/**
 * @internal
 *
 * One independently maintained set of moving or stationary entries. Each job
 * collects its own pages and tracks cell membership changes. The main thread
 * assigns disjoint cells for edits or exclusive ranges for a full rebuild.
 */
export class GridLayer3 {
	/**
	 * Published row columns, indexed by layer-local handles.
	 */
	public rows = gridRows(0, false);

	/**
	 * Source-page identities, revisions and conservative query summaries.
	 */
	public pages = gridPages(0);

	/**
	 * Start of each ordered cell slice. The next offset includes any reserved space.
	 */
	public offsets: Uint32Array = new Uint32Array(1);

	/**
	 * Contiguous memberships in row order, with three low bits for duplicate suppression.
	 */
	public packed: Uint32Array | Float64Array = new Uint32Array(0);

	/**
	 * Handles of bounds spanning too many cells or extending beyond the configured grid region.
	 */
	public overflow: Uint32Array = new Uint32Array(0);

	/**
	 * Shared page and partition work plan, updated on main before collection and packing.
	 */
	#plan = gridPlan();

	/** Main-thread scratch for checking available room without mutating published cursors. */
	#scratchEnds = new Uint32Array(0);

	/** Reusable edit lists. Each collector writes only its assigned partition. */
	readonly #edits = Array.from(
		{ length: GRID_MAX_PARTITIONS },
		(): Uint32Array => new Uint32Array(0)
	);

	/** Last source layout revision used to plan page ranges on main. */
	#layoutRevision?: number;

	/** Category edits can invalidate masks without changing any cell membership. */
	#categoriesChanged = false;

	/** Thread-local summaries are allocated only for queries with category filters. */
	#cellMasks?: GridCellMasks3;

	/** Exact reciprocal for binary power-of-two cell sizes, or zero to use division. */
	readonly #inverseCellSize: number;

	/**
	 * Persistent cell counts for each partition. Small edits update the affected
	 * counts directly so the partition can skip recounting unchanged rows.
	 */
	readonly #counts = Array.from(
		{ length: GRID_MAX_PARTITIONS },
		(): Uint32Array => new Uint32Array(0)
	);

	/**
	 * During a repack, partition zero starts at the cell offset. Later partitions
	 * start with the number of preceding entries in that cell. After packing, all
	 * cursors hold the absolute exclusive ends used by queries and incremental edits.
	 */
	readonly #cursors = Array.from(
		{ length: GRID_MAX_PARTITIONS },
		(): Uint32Array => new Uint32Array(0)
	);

	/**
	 * Creates one independently maintained layer. Large cell buffers are allocated when the layer
	 * first receives rows.
	 *
	 * @param source - Moving or stationary source available on the current thread.
	 * @param cellSize - World-space side length of each cell.
	 * @param region - Immutable cell addressing shared by both layers.
	 * @param publish - Emits shared-buffer replacements at maintenance boundaries.
	 */
	constructor(
		public readonly source: SpatialBatches<Bounds3Columns>,
		public readonly cellSize: number,
		public readonly region: GridRegion3,
		private readonly publish: (change: GridLayerChange3) => void
	) {
		const inverse = 1 / cellSize;
		this.#inverseCellSize =
			Number.isFinite(inverse) && 2 ** Math.round(Math.log2(cellSize)) === cellSize
				? inverse
				: 0;
	}

	/**
	 * Number of active source rows in the current maintenance plan.
	 */
	public get count(): number {
		return this.#plan.header[Header.Rows];
	}

	/**
	 * Number of populated source pages represented by the row snapshot.
	 */
	public get pageCount(): number {
		return this.#plan.header[Header.Pages];
	}

	/**
	 * Whether the source provides stable ECS page identities and change revisions.
	 */
	public get pageAware(): boolean {
		return this.#plan.header[Header.PageAware] !== 0;
	}

	/**
	 * Number of dirty partitions requiring collection in the current pass.
	 */
	public get collectCount(): number {
		return this.#plan.header[Header.Collect];
	}

	/**
	 * Number of partitions with assigned packing ranges after merge.
	 */
	public get buildCount(): number {
		return this.#plan.header[Header.Build];
	}

	/**
	 * Whether source membership, bounds or categories changed in the current pass.
	 */
	public get changed(): boolean {
		return this.#plan.header[Header.Changed] !== 0;
	}

	/**
	 * Number of active handles stored outside the packed cell ranges.
	 */
	public get overflowCount(): number {
		return this.#plan.header[Header.Overflow];
	}

	/** Number of disjoint row ranges retained by the published cell layout. */
	public get partitionCount(): number {
		return this.#plan.header[Header.Partitions];
	}

	/** Published page, row and overflow ranges, shared by packing and visibility jobs. */
	public get ranges(): GridPlan3 {
		return this.#plan;
	}

	/** Exclusive ends of the live memberships, excluding unused slots in each cell. */
	public get ends(): Uint32Array {
		return this.#cursors[this.#plan.header[Header.Partitions] - 1] ?? this.offsets;
	}

	/**
	 * Inclusive minimum and maximum occupied cell coordinates in XYZ order. An inverted range
	 * represents an empty grid.
	 */
	public get extent(): Float64Array {
		return this.#plan.extent;
	}

	/**
	 * Maximum cell span of non-overflow entries on each axis, used to expand cell envelopes for
	 * conservative frustum tests.
	 */
	public get span(): Uint8Array {
		return this.#plan.span;
	}

	/** Returns existing category summaries for this publication without allocating a cache. */
	public get cachedMasks(): GridCellMasks3 | undefined {
		this.#cellMasks?.refresh(this.#plan.maskRevision[0]);
		return this.#cellMasks;
	}

	/**
	 * Activates source-page revision tracking and publishes the initial shared storage on the main
	 * thread. The region and empty row buffers exist before the first source update.
	 */
	public init(): void {
		// Activate page revisions before any worker collects source data.
		this.#plan.header[Header.PageAware] = this.source.pages ? 1 : 0;
		this.publish({
			plan: this.#plan,
			rows: this.rows,
			pages: this.pages,
			offsets: this.offsets,
			packed: this.packed,
			overflow: this.overflow
		});
	}

	/**
	 * Binds the current thread to storage allocated on main. Worker jobs obtain these replacements
	 * before reading the plan or packing into new buffers.
	 *
	 * @param change - Newly allocated column views and partition buffers.
	 */
	public applyChanges(change: GridLayerChange3): void {
		if (change.plan) {
			this.#plan = change.plan;
		}
		if (change.rows) {
			this.rows = change.rows;
		}
		if (change.pages) {
			this.pages = change.pages;
		}
		if (change.offsets) {
			this.offsets = change.offsets;
		}
		if (change.packed) {
			this.packed = change.packed;
		}
		if (change.overflow) {
			this.overflow = change.overflow;
		}
		if (change.edits) {
			this.#edits[change.edits.index] = change.edits.entries;
		}
		if (change.partition) {
			const { index, counts, cursors } = change.partition;
			this.#counts[index] = counts;
			this.#cursors[index] = cursors;
		}
	}

	/**
	 * Enumerates populated pages, compares their revisions and assigns contiguous page ranges to
	 * collection partitions.
	 *
	 * @remarks Only changed pages are collected. A partition whose row range changes must recount
	 *   even if its remaining pages already have valid snapshots. Buffers grow on main before
	 *   worker jobs begin.
	 * @param workers - Number of available ECS execution threads.
	 */
	public prepare(workers: number): void {
		const { header, pageStarts, rowStarts, rowEnds, collectJobs, recount, changed } =
			this.#plan;
		const oldCount = this.count;
		const oldPages = this.pageCount;
		const oldPartitions = header[Header.Partitions];
		const previousPages = this.pages;
		const previousRows = this.rows;
		const sourcePages = this.source.pages;
		const layoutRevision = sourcePages?.layoutRevision;
		const stable = layoutRevision !== undefined && layoutRevision === this.#layoutRevision;
		this.#layoutRevision = layoutRevision;
		let wide = this.rows.bounds.minX instanceof Float64Array;
		// Promote a point snapshot once when a box appears. Retain the wider
		// layout across later removals to avoid reallocating on every edit.
		const wasPoints = pointColumns(previousRows.bounds);
		let points = wasPoints;
		let count = 0;
		let pageCount = 0;
		let changes = 0;
		// When both ends of a large ECS query are moving, let each collector read the
		// live revision stamps alongside its columns. Cold and sparse sources retain
		// the main-thread check so they can skip scheduling untouched partitions.
		const ecsPages = sourcePages instanceof QuerySpatialPages;
		const parallelChecks =
			workers > 1 &&
			oldPages >= PARALLEL_REVISION_PAGES &&
			ecsPages &&
			this.#boundsChanged(sourcePages, 0) &&
			this.#boundsChanged(sourcePages, oldPages - 1);
		if (stable && parallelChecks) {
			count = oldCount;
			pageCount = oldPages;
			this.pages.dirty.fill(0, 0, pageCount);
		} else if (sourcePages) {
			if (stable) {
				count = oldCount;
				for (const page of sourcePages) {
					changes |= this.#recordRevisions(pageCount++, page, false);
				}
			} else {
				for (const page of sourcePages) {
					// QuerySpatialPages already read each live count to flatten the layout.
					const cached = ecsPages && page instanceof QuerySpatialPage;
					const size = cached ? page.layoutCount : page.count;
					assert(Number.isSafeInteger(size) && size >= 0, 'Invalid spatial page count');
					if (size === 0) {
						continue;
					}
					// Cached ECS views retain their column types and projection for the
					// lifetime of the page, even when its active row count changes.
					const known =
						cached &&
						pageCount < oldPages &&
						this.pages.tableIds[pageCount] === page.tableId &&
						this.pages.pageIds[pageCount] === page.pageId;
					if (!known) {
						if (page instanceof QuerySpatialPage && page.projection) {
							points = false;
						} else {
							wide ||= !usesFloat32(page.bounds);
							points &&= pointColumns(page.bounds);
						}
					}
					changes |= this.#recordPage(pageCount, count, size, page, oldPages, parallelChecks);
					count += size;
					pageCount++;
				}
			}
		} else {
			// Iterable sources have no revision metadata. Recollect them each pass.
			wide = true;
			for (const [size, , bounds] of this.source) {
				assert(Number.isSafeInteger(size) && size >= 0, 'Invalid spatial batch count');
				if (size === 0) {
					continue;
				}
				points &&= pointColumns(bounds);
				this.#recordPage(pageCount, count, size, undefined, oldPages);
				count += size;
				pageCount++;
				changes = PageChange.All;
			}
		}
		assert(count <= INT32_MAX, 'Spatial grid entry capacity exceeded');
		const capacity = previousRows.ids.length;
		if (
			count > capacity ||
			points !== wasPoints ||
			(count && wide && previousRows.bounds.minX instanceof Float32Array)
		) {
			const next = count > capacity ? gridCapacity(count, capacity) : capacity;
			this.rows = gridRows(next, wide, points, previousRows);
		}
		if (this.pages !== previousPages || this.rows !== previousRows) {
			this.publish({
				pages: this.pages !== previousPages ? this.pages : undefined,
				rows: this.rows !== previousRows ? this.rows : undefined
			});
		}

		const incremental = this.region.count <= count && count <= GRID_COMPACT_ROWS;
		const partitions = Math.min(
			GRID_MAX_PARTITIONS,
			workers,
			Math.ceil(count / ROWS_PER_PARTITION),
			pageCount
		);
		if (partitions && this.offsets.length === 1) {
			this.offsets = new Uint32Array(allocateGridBuffer((this.region.count + 1) * 4));
			this.publish({ offsets: this.offsets });
		}
		header[Header.Rows] = count;
		header[Header.Pages] = pageCount;
		header[Header.Partitions] = partitions;
		header[Header.PageAware] = sourcePages ? 1 : 0;
		const resized = count !== oldCount || pageCount !== oldPages;
		this.#categoriesChanged = resized || (changes & PageChange.Category) !== 0;
		header[Header.Changed] = changes || resized ? 1 : 0;
		// Dense handles below the shorter length remain comparable, even if a swap
		// replaced an entity. Only the tail needs one-sided membership edits.
		// On a broadly moving layer the fused recount already visits every row.
		// Avoid building edit lists for a resize when a full pack is cheaper.
		const patchResize =
			count !== oldCount &&
			!parallelChecks &&
			incremental &&
			partitions === oldPartitions &&
			oldCount <= GRID_COMPACT_ROWS &&
			Math.abs(count - oldCount) * 2 < this.#edits[partitions - 1].length;
		header[Header.Rebuild] = partitions !== oldPartitions || (count !== oldCount && !patchResize) ? 1 : 0;
		header[Header.Build] = 0;
		header[Header.Patch] = 0;
		let jobCount = 0;
		let first = 0;
		for (let partition = 0; partition < partitions; partition++) {
			if (!this.#counts[partition].length) {
				const counts = new Uint32Array(allocateGridBuffer(this.region.count * 4));
				const cursors = new Uint32Array(allocateGridBuffer(this.region.count * 4));
				this.#counts[partition] = counts;
				this.#cursors[partition] = cursors;
				this.publish({ partition: { index: partition, counts, cursors } });
			}

			// Preserve complete pages and balance the jobs by active rows.
			const remaining = partitions - partition;
			const start = this.pages.starts[first];
			let end = pageStarts[partition + 1];
			// Keep interior boundaries when a small resize still leaves the same
			// dense ranges on both sides. Otherwise rebalance along page boundaries.
			const retained =
				patchResize &&
				remaining > 1 &&
				end > first &&
				end <= pageCount - remaining + 1 &&
				this.pages.starts[end] === rowEnds[partition] &&
				Math.abs(rowEnds[partition] - (count * (partition + 1)) / partitions) <= count / (4 * partitions);
			if (!retained && (!stable || partitions !== oldPartitions)) {
				const target = start + Math.ceil((count - start) / remaining);
				end = first + 1;
				while (end < pageCount - remaining + 1 && this.pages.starts[end] < target) {
					end++;
				}
				if (remaining === 1) {
					end = pageCount;
				}
			}
			const rowEnd = end === pageCount ? count : this.pages.starts[end];
			const force =
				partition >= oldPartitions ||
				rowStarts[partition] !== start ||
				rowEnds[partition] !== rowEnd;
			if (force && !(patchResize && remaining === 1 && rowStarts[partition] === start)) {
				header[Header.Rebuild] = 1;
			}
			if (incremental && (force || !this.#edits[partition].length)) {
				const entries = gridEdits(rowEnd - start, this.#edits[partition]);
				if (entries !== this.#edits[partition]) {
					this.#edits[partition] = entries;
					this.publish({ edits: { index: partition, entries } });
				}
			}
			pageStarts[partition] = first;
			rowStarts[partition] = start;
			rowEnds[partition] = rowEnd;
			// Use the last completed update as a predictor of cell membership churn.
			// In stable cells the existing histogram can survive bounds-only writes.
			this.#plan.pageChanges[partition] = 0;
			recount[partition] =
				(parallelChecks ? CountPlan.CheckRevisions : 0) |
				(force ? CountPlan.Required : 0) |
				(force || changed[partition] === MembershipChange.Repack ? CountPlan.Fused : 0);
			const entries = this.#edits[partition];
			if (entries.length) {
				entries[0] = incremental && !header[Header.Rebuild] ? 1 : 0;
			}
			changed[partition] = MembershipChange.None;
			let collect = force || parallelChecks;
			for (let page = first; !collect && page < end; page++) {
				collect = this.pages.dirty[page] !== 0;
			}
			if (collect) {
				collectJobs[jobCount++] = partition;
			}
			first = end;
		}
		pageStarts[partitions] = pageCount;
		header[Header.Collect] = jobCount;
		if (patchResize && !header[Header.Rebuild]) {
			this.#resizeTail(oldCount, count, this.#edits[partitions - 1]);
		}
	}

	/**
	 * Copies dirty pages and updates the population histogram from a bounded edit list. A changed
	 * partition boundary, overflow transition or exhausted edit list requires a fresh histogram.
	 *
	 * @remarks Each job owns a disjoint row range and a private count column in shared memory.
	 *   Unchanged partitions retain their counts for subsequent prefix sums.
	 * @param job - Index in the current list of dirty collection jobs.
	 */
	public collect(job: number): void {
		const { collectJobs, pageStarts, recount, changed, overflowCounts } = this.#plan;
		const partition = collectJobs[job];
		const first = pageStarts[partition];
		const end = pageStarts[partition + 1];
		const { tableIds, pageIds, counts, dirty } = this.pages;
		const countPlan = recount[partition];
		const checkRevisions = (countPlan & CountPlan.CheckRevisions) !== 0;
		let rebuild = (countPlan & CountPlan.Required) !== 0;
		// Fully refreshed, changing partitions count memberships while the bounds are hot.
		// Stable and partially dirty partitions retain their histogram until a range changes.
		let allBounds = (countPlan & CountPlan.Fused) !== 0;
		for (let page = first; allBounds && !checkRevisions && page < end; page++) {
			if (!(dirty[page] & PageChange.Bounds)) {
				allBounds = false;
				break;
			}
		}
		const histogram = allBounds ? this.#counts[partition] : undefined;
		if (histogram) {
			histogram.fill(0);
			overflowCounts[partition] = 0;
		}
		const sourcePages: SpatialPages<Bounds3Columns> | undefined = this.source.pages;
		if (sourcePages) {
			let changes = 0;
			for (let pageIndex = first; pageIndex < end; pageIndex++) {
				if (!checkRevisions && !dirty[pageIndex]) {
					continue;
				}
				const page: SpatialPage<Bounds3Columns> | undefined = sourcePages.get(
					tableIds[pageIndex],
					pageIds[pageIndex]
				);
				assert(
					page && page.count === counts[pageIndex],
					'Spatial page changed during collection'
				);
				if (checkRevisions) {
					const flags = this.#recordRevisions(pageIndex, page, dirty[pageIndex] !== 0);
					changes |= flags;
					if (!(flags & PageChange.Bounds)) {
						allBounds = false;
						if (!flags) {
							continue;
						}
					}
				}
				const bounds = page instanceof QuerySpatialPage && page.projection instanceof ShapeBounds3
					? page.projection
					: page.bounds;
				const updated = this.#collectPage(
					pageIndex,
					page.entities,
					bounds,
					page.category,
					partition,
					histogram
				);
				rebuild ||= updated;
			}
			this.#plan.pageChanges[partition] = changes;
			// A predicted full refresh may have skipped some pages. Restore their
			// histogram contributions before future patches reuse the counts.
			if (histogram && !allBounds) {
				this.#countCells(partition);
			}
		} else {
			let pageIndex = 0;
			for (const [count, ids, bounds, category] of this.source) {
				if (count === 0) {
					continue;
				}
				if (pageIndex >= first && pageIndex < end) {
					assert(count === counts[pageIndex], 'Spatial batch changed during collection');
					const updated = this.#collectPage(
						pageIndex,
						ids,
						bounds,
						category,
						partition,
						histogram
					);
					rebuild ||= updated;
				}
				if (++pageIndex >= end) {
					break;
				}
			}
			assert(pageIndex >= end, 'Spatial source lost a collection batch');
		}
		if (rebuild) {
			const edits = this.#edits[partition];
			if (!histogram) {
				if (edits[0]) {
					applyGridCounts(edits, this.#counts[partition]);
				} else {
					this.#countCells(partition);
				}
			}
			changed[partition] = edits[0] ? MembershipChange.Patch : MembershipChange.Repack;
		}
	}

	/**
	 * Chooses between patching and repacking after collecting all source partitions.
	 *
	 * @remarks Each cell owns one contiguous range in the published membership
	 * buffer. A patch assigns complete cells to workers. A repack assigns each
	 * worker a slice of every cell using prefix sums of the partition counts.
	 * Both strategies use disjoint writes and publish in handle order.
	 */
	public merge(): void {
		const { header, changed, overflowCounts, overflowOffsets, extent } = this.#plan;

		const partitions = header[Header.Partitions];
		let change: number = header[Header.Rebuild]
			? MembershipChange.Repack
			: MembershipChange.None;
		for (let partition = 0; partition < partitions; partition++) {
			change = Math.max(change, changed[partition]);
			const flags = this.#plan.pageChanges[partition];
			if (flags) {
				header[Header.Changed] = 1;
				this.#categoriesChanged ||= (flags & PageChange.Category) !== 0;
			}
		}
		const rebuild = change !== MembershipChange.None;
		if (rebuild || this.#categoriesChanged) {
			this.#plan.maskRevision[0]++;
		}
		// A removed trailing page can change the summary without dirtying a retained page.
		if (this.#categoriesChanged || header[Header.Rebuild]) {
			this.#summarizeCategories();
		}
		if (!rebuild) {
			return;
		}

		const span = this.span;
		const spans = this.pages.spans;
		span.fill(0);
		for (let page = 0; page < this.pageCount; page++) {
			span[0] = Math.max(span[0], spans[page * 3]);
			span[1] = Math.max(span[1], spans[page * 3 + 1]);
			span[2] = Math.max(span[2], spans[page * 3 + 2]);
		}

		if (change === MembershipChange.Patch) {
			if (!this.#scratchEnds.length) {
				this.#scratchEnds = new Uint32Array(this.region.count);
			}
			this.#scratchEnds.set(this.ends);
			if (
				canPatchGrid(
					this.#edits,
					partitions,
					this.offsets,
					this.#scratchEnds,
					this.region,
					extent,
					this.count * 4
				)
			) {
				header[Header.Patch] = 1;
				header[Header.Build] = partitions;
				return;
			}
		}
		// Limit spare space to dense layers, where cell updates can save a full pack.
		const spare =
			this.region.count <= this.count && this.count <= GRID_COMPACT_ROWS
				? Math.min(32, Math.ceil(this.count / this.region.count / 4))
				: 0;
		let total = this.#assignCells(partitions, spare);
		if (total > INT32_MAX && spare) {
			// Optional padding must never reduce the supported membership count.
			total = this.#assignCells(partitions, 0);
		}
		let overflow = 0;
		assert(total <= INT32_MAX, 'Spatial grid membership capacity exceeded');

		for (let partition = 0; partition < partitions; partition++) {
			overflowOffsets[partition] = overflow;
			overflow += overflowCounts[partition];
		}

		const previousPacked = this.packed;
		const previousOverflow = this.overflow;
		if (
			total > this.packed.length ||
			(this.count > GRID_COMPACT_ROWS && this.packed instanceof Uint32Array)
		) {
			const capacity =
				total > this.packed.length
					? gridCapacity(total, this.packed.length)
					: this.packed.length;
			this.packed = gridMemberships(capacity, this.count);
		}
		if (overflow > this.overflow.length) {
			this.overflow = new Uint32Array(
				allocateGridBuffer(gridCapacity(overflow, this.overflow.length) * 4)
			);
		}
		header[Header.Overflow] = overflow;
		header[Header.Build] = partitions;
		if (this.packed !== previousPacked || this.overflow !== previousOverflow) {
			this.publish({
				packed: this.packed !== previousPacked ? this.packed : undefined,
				overflow: this.overflow !== previousOverflow ? this.overflow : undefined
			});
		}
	}

	/**
	 * Patches the assigned cells or packs the row handles of a source partition.
	 *
	 * @remarks During a full pack each worker advances its own cursor column. Multi-cell
	 * entries mark the axes beyond their minimum cell in the low three bits.
	 * Queries use those bits to emit each entry just once.
	 * @param partition - Job index in the current build plan.
	 */
	public build(partition: number): void {
		const { header } = this.#plan;
		if (header[Header.Patch]) {
			patchGridCells(
				this.#edits,
				header[Header.Partitions],
				this.offsets,
				this.#cursors,
				this.packed,
				partition
			);
			return;
		}
		const cursors = this.#cursors[partition];
		if (partition > 0) {
			// Each job converts only its own relative starts to absolute write positions.
			const offsets = this.offsets;
			for (let cell = 0; cell < cursors.length; cell++) {
				cursors[cell] += offsets[cell];
			}
		}
		const { rowStarts, rowEnds, overflowOffsets, overflowCounts, span } = this.#plan;
		const { cellStarts, cellSpans } = this.rows;
		const { packed, overflow } = this;
		const start = rowStarts[partition];
		const end = rowEnds[partition];
		// With one membership per row, the partition needs only its cell addresses.
		if (!overflowCounts[partition] && !span[0] && !span[1] && !span[2]) {
			for (let row = start; row < end; row++) {
				packed[cursors[cellStarts[row]]++] = row * GRID_ROW_STRIDE;
			}
			return;
		}

		const { width, height } = this.region;
		const plane = width * height;
		let overflowOffset = overflowOffsets[partition];
		for (let row = start; row < end; row++) {
			const cell = cellStarts[row];
			if (cell === GRID_OVERFLOW) {
				overflow[overflowOffset++] = row;
				continue;
			}
			const cellSpan = cellSpans[row];
			const entry = row * GRID_ROW_STRIDE;
			if (cellSpan === 0) {
				packed[cursors[cell]++] = entry;
				continue;
			}
			const sx = cellSpan & 63,
				sy = (cellSpan >>> 6) & 63,
				sz = cellSpan >>> 12;
			for (let z = 0; z <= sz; z++) {
				for (let y = 0; y <= sy; y++) {
					const base = cell + z * plane + y * width;
					for (let x = 0; x <= sx; x++) {
						const continuation = (x ? 1 : 0) | (y ? 2 : 0) | (z ? 4 : 0);
						packed[cursors[base + x]++] = entry + continuation;
					}
				}
			}
		}
	}

	/**
	 * Tests whether the query can skip all per-row category reads in this layer.
	 * Every row qualifies if it shares a requested bit, or if the query covers
	 * the union of categories and no row has an empty mask.
	 *
	 * @param mask - Requested categories.
	 * @returns True when the published page summaries guarantee a match for every row.
	 */
	public matchesAll(mask: number): boolean {
		const { header } = this.#plan;
		return (
			(header[Header.AllMask] & mask) !== 0 ||
			(!header[Header.HasZeroMask] && (header[Header.AnyMask] & ~mask) === 0)
		);
	}

	/**
	 * Reuses category summaries until a cell membership or category changes.
	 * Bounds-only edits within the same cells preserve the summaries. Sparse
	 * layers check rows directly to keep scratch storage bounded by the row count.
	 *
	 * @param mask - Requested categories.
	 * @returns The local cache, or undefined when a cell filter is unnecessary.
	 */
	public cellMasks(mask: number): GridCellMasks3 | undefined {
		if (mask >>> 0 === SpatialMask.All || this.region.count > this.count) {
			return undefined;
		}
		this.#cellMasks ??= new GridCellMasks3(this);
		return this.cachedMasks;
	}

	/**
	 * Finds the first packed slice that can own an overlap in each cell. The
	 * preceding partition's final cursor is the next partition's start.
	 *
	 * @param start - Inclusive layer-local lower bound on the first row of a pair.
	 * @returns Per-cell starts of the first eligible partition.
	 */
	public ownerStarts(start: number): Uint32Array {
		const { header, rowEnds } = this.#plan;
		let first = 0;
		while (first + 1 < header[Header.Partitions] && rowEnds[first] <= start) {
			first++;
		}
		return first === 0 ? this.offsets : this.#cursors[first - 1];
	}

	/**
	 * Finds the last packed slice that can own an overlap in each cell. The
	 * second row of a pair can still belong to any later partition.
	 *
	 * @param limit - Exclusive layer-local upper bound on the first row of a pair.
	 * @returns Per-cell ends of the last eligible partition.
	 */
	public ownerEnds(limit: number): Uint32Array {
		const { header, rowStarts } = this.#plan;
		let last = header[Header.Partitions] - 1;
		while (last > 0 && rowStarts[last] >= limit) {
			last--;
		}
		return this.#cursors[last];
	}

	/**
	 * Releases this thread's references to all shared row, page, cell and partition buffers. The
	 * fixed region remains available if the layer is initialized again.
	 */
	public dispose(): void {
		this.rows = gridRows(0, false);
		this.pages = gridPages(0);
		this.offsets = new Uint32Array(1);
		this.#cellMasks = undefined;
		this.packed = new Uint32Array(0);
		this.overflow = new Uint32Array(0);
		this.#plan = gridPlan();
		this.#layoutRevision = undefined;
		this.#scratchEnds = new Uint32Array(0);
		this.#edits.fill(new Uint32Array(0));
		this.#counts.fill(new Uint32Array(0));
		this.#cursors.fill(new Uint32Array(0));
	}

	/**
	 * Publishes the union and intersection of the active pages' category bits.
	 * Workers finish writing page summaries before merge, so each reader can
	 * use the same three shared words until membership or categories change.
	 */
	#summarizeCategories(): void {
		const { header } = this.#plan;
		const { anyMask, allMask, hasZeroMask } = this.pages;
		let any = 0;
		let all: number = SpatialMask.All;
		let hasZero = 0;
		for (let page = 0; page < header[Header.Pages]; page++) {
			any |= anyMask[page];
			all &= allMask[page];
			hasZero |= hasZeroMask[page];
		}
		header[Header.AnyMask] = any;
		header[Header.AllMask] = all;
		header[Header.HasZeroMask] = hasZero;
	}

	/**
	 * Assigns disjoint cell slices for a full pack. Allow for movement into empty
	 * cells using the mean population, plus local headroom in busier cells. Cap
	 * both contributions so isolated clusters cannot reserve unbounded slack.
	 *
	 * @returns Required membership capacity, including reserved slots.
	 */
	#assignCells(partitions: number, spare: number): number {
		const { minX, minY, minZ, maxX, maxY, maxZ, count } = this.region;
		let total = 0;
		const { offsets, extent } = this;
		const counts = this.#counts;
		const cursors = this.#cursors;
		extent[0] = extent[1] = extent[2] = Infinity;
		extent[3] = extent[4] = extent[5] = -Infinity;
		if (partitions) {
			// Accumulate whole histogram columns in order. Each partial sum is the
			// next partition's relative start. The last sum can reuse offsets until
			// the scan below replaces each cell's population with its absolute start.
			let sizes = counts[0];
			if (partitions > 1) {
				cursors[1].set(sizes);
			}
			for (let partition = 1; partition < partitions; partition++) {
				const source = counts[partition];
				const next = partition + 1 < partitions ? cursors[partition + 1] : offsets;
				for (let cell = 0; cell < count; cell++) {
					next[cell] = sizes[cell] + source[cell];
				}
				sizes = next;
			}

			const first = cursors[0];
			let cell = 0;
			for (let z = minZ; z <= maxZ; z++) {
				for (let y = minY; y <= maxY; y++) {
					for (let x = minX; x <= maxX; x++, cell++) {
						const size = sizes[cell];
						offsets[cell] = total;
						first[cell] = total;
						total += size;
						if (size) {
							extent[0] = Math.min(extent[0], x);
							extent[1] = Math.min(extent[1], y);
							extent[2] = Math.min(extent[2], z);
							extent[3] = Math.max(extent[3], x);
							extent[4] = Math.max(extent[4], y);
							extent[5] = Math.max(extent[5], z);
						}
						if (spare) {
							total += spare + Math.min(32, size >>> 2);
						}
					}
				}
			}
			offsets[cell] = total;
		} else {
			offsets.fill(0);
		}
		return total;
	}

	/**
	 * Records removed memberships before collection overwrites the previous snapshot.
	 * New rows receive a sentinel so collection can insert them even when recycled
	 * storage happens to contain the same address. An overflow or a full log falls
	 * back to recounting the final partition and repacking the layer.
	 */
	#resizeTail(previous: number, count: number, entries: Uint32Array): void {
		const { cellStarts, cellSpans } = this.rows;
		if (count > previous) {
			cellStarts.fill(GRID_ABSENT, previous, count);
			cellSpans.fill(0, previous, count);
			return;
		}
		for (let row = count; row < previous && entries[0]; row++) {
			recordGridEdit(entries, this.region, row, cellStarts[row], cellSpans[row], GRID_ABSENT, 0);
		}
	}

	/** A missing page or a cold endpoint falls back to the regular layout scan. */
	#boundsChanged(source: SpatialPages<Bounds3Columns>, index: number): boolean {
		const { tableIds, pageIds, boundsRevisions } = this.pages;
		const page = source.get(tableIds[index], pageIds[index]);
		return page !== undefined && boundsRevisions[index] !== page.boundsRevision;
	}

	/**
	 * Records the identity, row range and revision stamps of a source page.
	 *
	 * @param index - Page index in the current snapshot.
	 * @param start - First dense row owned by the page.
	 * @param count - Active row count.
	 * @param page - Page metadata when the source provides revisions.
	 * @param oldCount - Number of pages in the preceding publication.
	 * @param defer - Leave live revision reads to the collecting partition.
	 * @returns Bit mask of changed page columns.
	 */
	#recordPage(
		index: number,
		start: number,
		count: number,
		page: SpatialPage<Bounds3Columns> | undefined,
		oldCount: number,
		defer = false
	): number {
		if (index >= this.pages.counts.length) {
			this.pages = gridPages(gridCapacity(index + 1, this.pages.counts.length), this.pages);
		}
		const { tableIds, pageIds, starts, counts } = this.pages;
		const tableId = page?.tableId ?? 0;
		const pageId = page?.pageId ?? 0;
		const layoutChanged =
			!page ||
			index >= oldCount ||
			tableIds[index] !== tableId ||
			pageIds[index] !== pageId ||
			starts[index] !== start ||
			counts[index] !== count;
		if (layoutChanged) {
			tableIds[index] = tableId;
			pageIds[index] = pageId;
			starts[index] = start;
			counts[index] = count;
		}
		if (defer) {
			// The collector must refresh all columns if dense handles have shifted.
			this.pages.dirty[index] = layoutChanged ? PageChange.All : 0;
			return 0;
		}
		return this.#recordRevisions(index, page, layoutChanged);
	}

	/**
	 * Records independent membership, bounds and category revisions. Membership
	 * changes invalidate the alignment of all row columns, even at equal counts.
	 *
	 * @param index - Dense source-page index in the current maintenance plan.
	 * @param page - Source page, or undefined for a revisionless iterable batch.
	 * @param layoutChanged - Whether the page identity or row range changed.
	 * @returns Bit mask of changed page columns.
	 */
	#recordRevisions(
		index: number,
		page: SpatialPage<Bounds3Columns> | undefined,
		layoutChanged: boolean
	): number {
		const { membership, boundsRevisions, categoryRevisions, dirty } = this.pages;
		const member = page?.membershipRevision ?? 0;
		const bounds = page?.boundsRevision ?? 0;
		const category = page?.categoryRevision ?? -1;
		let flags = 0;
		if (layoutChanged || membership[index] !== member) {
			flags = PageChange.All;
			membership[index] = member;
		}
		if (flags || boundsRevisions[index] !== bounds) {
			flags |= PageChange.Bounds;
			boundsRevisions[index] = bounds;
		}
		if (flags & PageChange.Membership || categoryRevisions[index] !== category) {
			flags |= PageChange.Category;
			categoryRevisions[index] = category;
		}
		dirty[index] = flags;
		return flags;
	}

	/**
	 * Copies one source page into the contiguous snapshot, updates category and bounds summaries
	 * and compares cached cell ranges.
	 *
	 * @param page - Page index and owner of the destination row range.
	 * @param entities - Full entity IDs in source order.
	 * @param bounds - Aligned source bounds columns.
	 * @param category - Optional category mask column.
	 * @param partition - Owner of the row and cell count ranges.
	 * @param histogram - Optional count column refreshed during bounds collection.
	 * @returns Whether a row entered, left or changed its packed cell range.
	 */
	#collectPage(
		page: number,
		entities: ArrayLike<EntityId>,
		bounds: Bounds3Columns | ShapeBounds3,
		category: SpatialCategoryColumns | undefined,
		partition: number,
		histogram: Uint32Array | undefined
	): boolean {
		const { ids, masks, pageIndices } = this.rows;
		const start = this.pages.starts[page];
		const count = this.pages.counts[page];
		const flags = this.pages.dirty[page];
		if (flags & PageChange.Membership) {
			if (entities instanceof BigUint64Array) {
				ids.set(entities.subarray(0, count), start);
			} else {
				for (let row = 0; row < count; row++) {
					ids[start + row] = entities[row];
				}
			}
			pageIndices.fill(page, start, start + count);
		}
		if (flags & PageChange.Category) {
			let anyMask = 0;
			let allMask: number = SpatialMask.All;
			let hasZeroMask = 0;
			if (category) {
				const categories = category.mask;
				for (let row = 0; row < count; row++) {
					const mask = categories[row] >>> 0;
					masks[start + row] = mask;
					anyMask |= mask;
					allMask &= mask;
					hasZeroMask |= Number(mask === SpatialMask.None);
				}
			} else {
				masks.fill(SpatialMask.All, start, start + count);
				anyMask = SpatialMask.All;
			}
			this.pages.anyMask[page] = anyMask;
			this.pages.allMask[page] = allMask;
			this.pages.hasZeroMask[page] = hasZeroMask;
		}
		if (!(flags & PageChange.Bounds)) {
			return false;
		}
		if (!(bounds instanceof ShapeBounds3) && this.rows.bounds.minX === this.rows.bounds.maxX) {
			return this.#collectPoints(page, start, count, bounds, partition, histogram);
		}
		return this.#collectBounds(page, start, count, bounds, partition, histogram);
	}

	/**
	 * Collects a page of points into three snapshot columns. Each point has
	 * exactly one cell or one overflow entry, so its span is always zero.
	 * The page summary still covers all points, including those outside the grid.
	 * Check its two corners before assigning cells so fully contained pages
	 * can use linear addresses without six range checks per point.
	 *
	 * @param page - Source page whose bounds summary is being updated.
	 * @param start - First dense row in the destination columns.
	 * @param count - Number of active points on the page.
	 * @param bounds - Source columns sharing each axis's minimum and maximum.
	 * @param partition - Partition receiving the count of points outside the grid.
	 * @param histogram - Optional cell count column refreshed by this collection job.
	 * @returns Whether any point changed its cell or crossed the grid boundary.
	 */
	#collectPoints(
		page: number,
		start: number,
		count: number,
		bounds: Bounds3Columns,
		partition: number,
		histogram: Uint32Array | undefined
	): boolean {
		assert(pointColumns(bounds), 'Spatial point source changed during collection');
		const { cellStarts, bounds: target } = this.rows;
		const { minX, minY, minZ } = bounds;
		const { minX: tx, minY: ty, minZ: tz } = target;
		const { cellSize: size, region } = this;
		const inverse = this.#inverseCellSize;
		let lowerX = Infinity,
			lowerY = Infinity,
			lowerZ = Infinity;
		let upperX = -Infinity,
			upperY = -Infinity,
			upperZ = -Infinity;
		for (let row = 0; row < count; row++) {
			const index = start + row;
			const x = minX[row],
				y = minY[row],
				z = minZ[row];
			// Custom array-like columns can supply values that Math.min would coerce.
			assert(
				typeof x === 'number' && typeof y === 'number' && typeof z === 'number',
				'Invalid indexed spatial bounds'
			);
			tx[index] = x;
			ty[index] = y;
			tz[index] = z;
			lowerX = Math.min(lowerX, x);
			lowerY = Math.min(lowerY, y);
			lowerZ = Math.min(lowerZ, z);
			upperX = Math.max(upperX, x);
			upperY = Math.max(upperY, y);
			upperZ = Math.max(upperZ, z);
		}
		this.#storePageBounds(page, lowerX, lowerY, lowerZ, upperX, upperY, upperZ);

		const xMin = Math.floor(lowerX / size);
		const yMin = Math.floor(lowerY / size);
		const zMin = Math.floor(lowerZ / size);
		const xMax = Math.floor(upperX / size);
		const yMax = Math.floor(upperY / size);
		const zMax = Math.floor(upperZ / size);
		const inside =
			xMin >= region.minX && xMax <= region.maxX &&
			yMin >= region.minY && yMax <= region.maxY &&
			zMin >= region.minZ && zMax <= region.maxZ;
		const end = start + count;
		const edits = this.#edits[partition];
		let changed = false;
		if (inside) {
			const { minX: x0, minY: y0, minZ: z0, width, height } = region;
			// A page contained in one cell has a single contribution to the histogram.
			// A repack can assign all rows with one fill. Otherwise retain exact edits.
			if (xMin === xMax && yMin === yMax && zMin === zMax) {
				const cell = xMin - x0 + (yMin - y0 + (zMin - z0) * height) * width;
				if (histogram) {
					histogram[cell] += count;
					if (this.#plan.header[Header.Rebuild]) {
						cellStarts.fill(cell, start, end);
						return true;
					}
				}
				for (let row = start; row < end; row++) {
					if (cellStarts[row] !== cell) {
						recordGridEdit(edits, region, row, cellStarts[row], 0, cell, 0);
						cellStarts[row] = cell;
						changed = true;
					}
				}
				return changed;
			}
			// Containment guarantees signed cell coordinates. Keep the repack loop
			// independent so it never reads the old cell or checks the edit log.
			if (histogram && this.#plan.header[Header.Rebuild]) {
				for (let index = start; index < end; index++) {
					const x = (Math.floor(inverse ? tx[index] * inverse : tx[index] / size) | 0) - x0;
					const y = (Math.floor(inverse ? ty[index] * inverse : ty[index] / size) | 0) - y0;
					const z = (Math.floor(inverse ? tz[index] * inverse : tz[index] / size) | 0) - z0;
					const cell = (x + (y + z * height) * width) | 0;
					cellStarts[index] = cell;
					histogram[cell]++;
				}
				return true;
			}
			for (let index = start; index < end; index++) {
				const x = (Math.floor(inverse ? tx[index] * inverse : tx[index] / size) | 0) - x0;
				const y = (Math.floor(inverse ? ty[index] * inverse : ty[index] / size) | 0) - y0;
				const z = (Math.floor(inverse ? tz[index] * inverse : tz[index] / size) | 0) - z0;
				const cell = (x + (y + z * height) * width) | 0;
				if ((cellStarts[index] | 0) !== cell) {
					recordGridEdit(edits, region, index, cellStarts[index], 0, cell, 0);
					cellStarts[index] = cell;
					changed = true;
				}
				if (histogram) {
					histogram[cell]++;
				}
			}
			return changed;
		}

		let overflow = 0;
		for (let index = start; index < end; index++) {
			const cell = region.find(
				Math.floor(tx[index] / size),
				Math.floor(ty[index] / size),
				Math.floor(tz[index] / size)
			);
			// The unsigned column stores -1 as GRID_OVERFLOW.
			if ((cellStarts[index] | 0) !== cell) {
				recordGridEdit(edits, region, index, cellStarts[index], 0, cell, 0);
				cellStarts[index] = cell;
				changed = true;
			}
			if (histogram) {
				if (cell < 0) {
					overflow++;
				} else {
					histogram[cell]++;
				}
			}
		}
		if (histogram) {
			this.#plan.overflowCounts[partition] += overflow;
		}
		return changed;
	}

	/**
	 * Projects local shapes or copies explicit bounds while computing cell memberships.
	 * Deriving each box here avoids filling and rereading six temporary columns.
	 * When every page in a partition needs fresh bounds, count memberships while collecting them
	 * to avoid a second scan over the row snapshot.
	 *
	 * @param page - Source page owning the row range and summaries.
	 * @param start - First dense row in the destination columns.
	 * @param count - Number of active source rows.
	 * @param bounds - Source bounds aligned with the page's entity IDs.
	 * @param partition - Partition receiving the count for overflow entries.
	 * @param histogram - Optional cell count column refreshed by this collection job.
	 * @returns Whether any packed cell membership in the page changed.
	 */
	#collectBounds(
		page: number,
		start: number,
		count: number,
		bounds: Bounds3Columns | ShapeBounds3,
		partition: number,
		histogram: Uint32Array | undefined
	): boolean {
		const { cellStarts, cellSpans, bounds: target } = this.rows;
		// Local shapes supply centers and half-extents in place of the two corners.
		const centered = bounds instanceof ShapeBounds3;
		const scale = centered && bounds.scale;
		const rotation = centered && bounds.rotation;
		const sphere = centered && bounds.sphere;
		const transformed = Boolean(scale || rotation);
		const minX = centered ? bounds.center.x : bounds.minX;
		const minY = centered ? bounds.center.y : bounds.minY;
		const minZ = centered ? bounds.center.z : bounds.minZ;
		const maxX = centered ? bounds.half.x : bounds.maxX;
		const maxY = centered ? bounds.half.y : bounds.maxY;
		const maxZ = centered ? bounds.half.z : bounds.maxZ;
		const { minX: tx, minY: ty, minZ: tz, maxX: ux, maxY: uy, maxZ: uz } = target;
		const size = this.cellSize;
		const inverse = this.#inverseCellSize;
		const region = this.region;
		let lowerX = Infinity,
			lowerY = Infinity,
			lowerZ = Infinity;
		let upperX = -Infinity,
			upperY = -Infinity,
			upperZ = -Infinity;
		let spanX = 0,
			spanY = 0,
			spanZ = 0;
		let changed = false;
		let overflow = 0;
		const edits = this.#edits[partition];
		const typed = centered || usesFloat32(bounds);
		for (let row = 0; row < count; row++) {
			const index = start + row;
			let ax = minX[row],
				ay = minY[row],
				az = minZ[row];
			let bx = maxX[row],
				by = maxY[row],
				bz = maxZ[row];
			if (centered) {
				assert(bx >= 0 && by >= 0 && bz >= 0, 'Spatial dimensions must be nonnegative');

				// Skip both transforms for plain shapes. Mirror ShapeBounds3.calculate
				// in scalars so projection and cell assignment share a single pass.
				if (transformed) {
					if (scale) {
						const sx = Math.abs(scale.x[row]);
						const sy = Math.abs(scale.y[row]);
						const sz = Math.abs(scale.z[row]);
						if (sphere) {
							bx = by = bz = bx * Math.max(sx, sy, sz);
						} else {
							bx *= sx;
							by *= sy;
							bz *= sz;
						}
					}

					if (rotation) {
						const qx = rotation.x[row], qy = rotation.y[row];
						const qz = rotation.z[row], qw = rotation.w[row];
						const xx = 2 * qx * qx, yy = 2 * qy * qy, zz = 2 * qz * qz;
						const xy = 2 * qx * qy, xz = 2 * qx * qz, yz = 2 * qy * qz;
						const wx = 2 * qw * qx, wy = 2 * qw * qy, wz = 2 * qw * qz;
						const dx = Math.abs(1 - yy - zz) * bx + Math.abs(xy - wz) * by + Math.abs(xz + wy) * bz;
						const dy = Math.abs(xy + wz) * bx + Math.abs(1 - xx - zz) * by + Math.abs(yz - wx) * bz;
						bz = Math.abs(xz - wy) * bx + Math.abs(yz + wx) * by + Math.abs(1 - xx - yy) * bz;
						bx = dx;
						by = dy;
					}
				}

				// Round before cell assignment to agree with explicitly stored f32 bounds.
				const x = ax, y = ay, z = az;
				ax = Math.fround(x - bx);
				ay = Math.fround(y - by);
				az = Math.fround(z - bz);
				bx = Math.fround(x + bx);
				by = Math.fround(y + by);
				bz = Math.fround(z + bz);
			} else {
				assert(
					(typed ||
						(typeof ax === 'number' &&
							typeof ay === 'number' &&
							typeof az === 'number' &&
							typeof bx === 'number' &&
							typeof by === 'number' &&
							typeof bz === 'number')) &&
						ax <= bx &&
						ay <= by &&
						az <= bz,
					'Invalid indexed spatial bounds'
				);
			}
			tx[index] = ax;
			ty[index] = ay;
			tz[index] = az;
			ux[index] = bx;
			uy[index] = by;
			uz[index] = bz;
			lowerX = Math.min(lowerX, ax);
			lowerY = Math.min(lowerY, ay);
			lowerZ = Math.min(lowerZ, az);
			upperX = Math.max(upperX, bx);
			upperY = Math.max(upperY, by);
			upperZ = Math.max(upperZ, bz);

			// Branch once per box. Keep division for non-powers of two to preserve boundary rounding.
			let x0: number, y0: number, z0: number, x1: number, y1: number, z1: number;
			if (inverse) {
				x0 = Math.floor(ax * inverse);
				y0 = Math.floor(ay * inverse);
				z0 = Math.floor(az * inverse);
				x1 = Math.floor(bx * inverse);
				y1 = Math.floor(by * inverse);
				z1 = Math.floor(bz * inverse);
			} else {
				x0 = Math.floor(ax / size);
				y0 = Math.floor(ay / size);
				z0 = Math.floor(az / size);
				x1 = Math.floor(bx / size);
				y1 = Math.floor(by / size);
				z1 = Math.floor(bz / size);
			}
			let cell = -1;
			let span = 0;
			// Check the full coordinates before narrowing to signed words. An
			// in-region span fits because every grid dimension fits in 31 bits.
			if (
				x0 >= region.minX &&
				y0 >= region.minY &&
				z0 >= region.minZ &&
				x1 <= region.maxX &&
				y1 <= region.maxY &&
				z1 <= region.maxZ
			) {
				const line =
					((y0 | 0) - region.minY + ((z0 | 0) - region.minZ) * region.height) | 0;
				cell = ((x0 | 0) - region.minX + line * region.width) | 0;
				const sx = (x1 - x0) | 0,
					sy = (y1 - y0) | 0,
					sz = (z1 - z0) | 0;
				if (sx | sy | sz) {
					if ((sx + 1) * (sy + 1) * (sz + 1) > MAX_CELLS_PER_ENTRY) {
						cell = -1;
					} else {
						span = sx | (sy << 6) | (sz << 12);
						spanX = Math.max(spanX, sx);
						spanY = Math.max(spanY, sy);
						spanZ = Math.max(spanZ, sz);
					}
				}
			}
			// Read GRID_OVERFLOW as -1 to compare both addresses as signed integers.
			if ((cellStarts[index] | 0) !== cell || cellSpans[index] !== span) {
				recordGridEdit(
					edits,
					region,
					index,
					cellStarts[index],
					cellSpans[index],
					cell,
					span
				);
				cellStarts[index] = cell;
				cellSpans[index] = span;
				changed = true;
			}
			if (histogram) {
				if (cell < 0) {
					overflow++;
				} else if (span === 0) {
					histogram[cell]++;
				} else {
					this.#countRange(histogram, cell, span);
				}
			}
		}
		this.#storePageBounds(page, lowerX, lowerY, lowerZ, upperX, upperY, upperZ);
		if (histogram) {
			this.#plan.overflowCounts[partition] += overflow;
		}
		this.pages.spans[page * 3] = spanX;
		this.pages.spans[page * 3 + 1] = spanY;
		this.pages.spans[page * 3 + 2] = spanZ;
		return changed;
	}

	/**
	 * Validates and stores the extrema of a nonempty page. The reductions
	 * propagate NaN, and ordered bounds always expose an infinite endpoint
	 * in at least one minimum or maximum.
	 */
	#storePageBounds(
		page: number,
		minX: number,
		minY: number,
		minZ: number,
		maxX: number,
		maxY: number,
		maxZ: number
	): void {
		assert(
			Number.isFinite(minX) &&
				Number.isFinite(minY) &&
				Number.isFinite(minZ) &&
				Number.isFinite(maxX) &&
				Number.isFinite(maxY) &&
				Number.isFinite(maxZ),
			'Invalid indexed spatial bounds'
		);
		const summary = this.pages.bounds;
		summary.minX[page] = minX;
		summary.minY[page] = minY;
		summary.minZ[page] = minZ;
		summary.maxX[page] = maxX;
		summary.maxY[page] = maxY;
		summary.maxZ[page] = maxZ;
	}

	/**
	 * Recounts a changed partition using its cached inclusive cell ranges.
	 *
	 * @remarks Stable cell addresses allow direct writes into a reusable count
	 * column. Other partitions keep their previous counts until their own cell
	 * memberships change.
	 * @param partition - Partition owning the rows and count column.
	 */
	#countCells(partition: number): void {
		const counts = this.#counts[partition];
		counts.fill(0);

		const { rowStarts, rowEnds, overflowCounts } = this.#plan;
		const { cellStarts, cellSpans } = this.rows;
		const end = rowEnds[partition];
		let overflow = 0;
		for (let row = rowStarts[partition]; row < end; row++) {
			const cell = cellStarts[row];
			if (cell === GRID_OVERFLOW) {
				overflow++;
			} else if (cellSpans[row] === 0) {
				counts[cell]++;
			} else {
				this.#countRange(counts, cell, cellSpans[row]);
			}
		}
		overflowCounts[partition] = overflow;
	}

	/**
	 * Counts all cells covered by a multi-cell entry from its compact address and spans.
	 *
	 * @param counts - Partition's cell population column.
	 * @param cell - Linear address of the entry's minimum cell.
	 * @param span - Packed inclusive XYZ spans.
	 */
	#countRange(counts: Uint32Array, cell: number, span: number): void {
		const { width, height } = this.region;
		const plane = width * height;
		const sx = span & 63,
			sy = (span >>> 6) & 63,
			sz = span >>> 12;
		for (let z = 0; z <= sz; z++) {
			for (let y = 0; y <= sy; y++) {
				const base = cell + z * plane + y * width;
				for (let x = 0; x <= sx; x++) {
					counts[base + x]++;
				}
			}
		}
	}
}
