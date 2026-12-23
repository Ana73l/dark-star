import { assert, NIL_ID } from '@dark-star/ecs';
import type { EntityId, ResourcePartitions } from '@dark-star/ecs';

import { SpatialQueryBuffers, SpatialResultBuffer } from '../../query-results';
import type {
	RayHit,
	RayResultBuffer,
	SpatialBatchResultBuffer,
	SpatialEntityColumn,
	SpatialPageResultBuffer,
	SpatialPairQuery,
	SpatialPairResultBuffer
} from '../../query-results';
import { SpatialMask } from '../../spatial-category';
import type { SpatialQueryMasks } from '../../spatial-category';
import type { SpatialBuildPartition, SpatialCollectPartition } from '../../spatial-maintenance';
import type { SpatialRows } from '../../index-sources/spatial-source';
import type { Bounds3, Bounds3Columns, Radius3Columns } from '../../spatial3/bounds3';
import { classifyFrustum, intersectsFrustum } from '../../spatial3/bounds3-geometry';
import type { Ray3 } from '../../spatial3/ray3';
import type { SpatialStructure3 } from '../../spatial3/spatial-structure3';
import { GRID_MAX_PARTITIONS, GridLayer3 } from './grid-layer3';
import type { GridLayerChange3 } from './grid-layer3';
import {
	allocateGridBuffer,
	gridCapacity,
	gridRow,
	GridRegion3,
	GRID_OVERFLOW,
	UINT32_MAX
} from './grid-storage3';
import type { GridPages3 } from './grid-storage3';
import { gridFrustum, type GridFrustum3 } from './frustum-query-batch3';
import { GridQueries3 } from './grid-queries3';
import type { NearestHit3 } from './grid-queries3';

/** A fully matched page needs no offset into the list of individual rows. */
const WHOLE_PAGE = UINT32_MAX;

/**
 * Configuration of a bounded three-dimensional packed uniform grid.
 *
 * @remarks Both options define a fixed cell layout shared by every worker.
 * Storage scales with the number of cells in the region and active partitions.
 */
export interface PackedGrid3Options {
	/** Side length of a grid cell in world units. Choose a size near the common indexed object extent. */
	readonly cellSize: number;

	/**
	 * Finite world-space box covered by the directly addressed grid cells. The
	 * cell containing each maximum coordinate is included. Entries extending
	 * outside the region remain queryable through the overflow list.
	 */
	readonly bounds: Readonly<Bounds3>;
}

/** @internal Worker publication of replaced shared grid storage. */
type PackedGrid3Change =
	| { readonly clock: Float64Array }
	| { readonly layer: number; readonly change: GridLayerChange3 };

/**
 * Checks that an axis-aligned query has ordered coordinates. Infinite extents
 * are permitted for unbounded searches.
 */
const validBox = (
	minX: number,
	minY: number,
	minZ: number,
	maxX: number,
	maxY: number,
	maxZ: number
): void => {
	assert(minX <= maxX && minY <= maxY && minZ <= maxZ, 'Invalid spatial query bounds');
};

/**
 * Validates a sphere search center and nonnegative radius, allowing an infinite radius.
 */
const validRadius = (x: number, y: number, z: number, radius: number): void => {
	assert(
		Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && radius >= 0,
		'Invalid spatial radius query'
	);
};

/**
 * Validates the finite ray origin and nonzero finite direction, along with a
 * nonnegative maximum distance. The caller supplies a normalized direction.
 */
const validRay = (ray: Ray3): void => {
	assert(
		Number.isFinite(ray.originX) &&
			Number.isFinite(ray.originY) &&
			Number.isFinite(ray.originZ) &&
			Number.isFinite(ray.directionX) &&
			Number.isFinite(ray.directionY) &&
			Number.isFinite(ray.directionZ) &&
			(ray.directionX !== 0 || ray.directionY !== 0 || ray.directionZ !== 0) &&
			ray.maxDistance >= 0,
		'Invalid spatial ray'
	);
};

/**
 * Resolves a common category mask or a row-specific mask for a batch search.
 *
 * @param masks - Optional common or per-row category filter.
 * @param row - Active input row.
 * @returns The category mask accepted by that input row.
 */
const queryMask = (masks: SpatialQueryMasks | undefined, row: number): number =>
	masks === undefined ? SpatialMask.All : typeof masks === 'number' ? masks : masks[row];

/**
 * The page matches when all rows share a requested bit, or when the query
 * includes every category on the page and no row has an empty mask.
 * Other combinations require checking the individual rows.
 */
const matchesPageMask = (pages: GridPages3, page: number, mask: number): boolean =>
	(pages.allMask[page] & mask) !== 0 ||
	(!pages.hasZeroMask[page] && (pages.anyMask[page] & ~mask) === 0);

/**
 * Filters a contained page by category alone. The caller reserves space for the
 * page so a rejected row can leave its slot for the next match without branching.
 *
 * @param masks - Published category masks in layer order.
 * @param mask - Requested categories.
 * @param start - First row of the page.
 * @param end - Exclusive end of the page.
 * @param out - Flat handles or page-relative rows.
 * @param write - First free output offset.
 * @param base - Layer handle offset for flat results, or the negated page start
 *   for page-relative row indices.
 * @returns The next free output offset.
 */
const appendMaskedRows = (
	masks: Uint32Array,
	mask: number,
	start: number,
	end: number,
	out: Uint32Array,
	write: number,
	base: number
): number => {
	for (let row = start; row < end; row++) {
		out[write] = base + row;
		write += Number((masks[row] & mask) !== 0);
	}
	return write;
};

/**
 * Enumerates visible rows in source order. The first and last 32-bit words can
 * straddle a page boundary, so discard bits belonging to adjacent pages before
 * extracting the lowest set bit from each nonempty word.
 *
 * @param visible - Layer-local visibility bits produced by cell traversal.
 * @param start - First row of this page in the layer.
 * @param end - Exclusive end of this page in the layer.
 * @param out - Destination for page-relative row indices.
 * @param write - First free output offset.
 * @returns The next free output offset.
 */
const appendVisibleRows = (
	visible: Uint32Array,
	start: number,
	end: number,
	out: Uint32Array,
	write: number
): number => {
	const last = (end - 1) >>> 5;
	for (let index = start >>> 5; index <= last; index++) {
		let bits = visible[index];
		if (!bits) {
			continue;
		}
		const first = index * 32;
		if (first < start) {
			bits &= -1 << (start - first);
		}
		if (first + 32 > end) {
			bits &= UINT32_MAX >>> (first + 32 - end);
		}
		while (bits) {
			out[write++] = first + 31 - Math.clz32(bits & -bits) - start;
			bits &= bits - 1;
		}
	}
	return write;
};

/**
 * A worker-capable 3D uniform grid with packed cell memberships.
 *
 * @remarks
 * The configured bounds define a fixed region of directly addressed cells.
 * Separate moving and stationary layers retain their packed memberships until
 * source changes require an update. Workers patch small sets of changes in
 * place when the affected cells have enough room. A full rebuild uses prefix
 * sums to assign exclusive packing ranges to workers. Large or out-of-region
 * bounds are stored once in a separate list and remain queryable.
 *
 * Query result buffers are reused within each index instance. Supply an explicit
 * output buffer when several results must coexist.
 *
 * Spatial handles are dense within a published revision, with moving entries
 * followed by stationary entries. All queries test the published bounds and
 * return reusable typed-array results. Page queries use the original ECS page
 * identities and membership revisions.
 */
export class PackedGrid3 implements SpatialStructure3<readonly PackedGrid3Change[]> {
	/** @internal Worker-local access to the two layers for batched page queries. */
	public readonly [gridFrustum]: GridFrustum3;

	/**
	 * Resource partitions collecting changed spatial source pages and counting cell memberships.
	 * The length reflects the current preparation pass.
	 */
	public readonly collectPartitions: ResourcePartitions<SpatialCollectPartition>;

	/**
	 * Worker jobs that patch disjoint cells or repack memberships into exclusive ranges.
	 * The length is zero when every layer can reuse its memberships.
	 */
	public readonly buildPartitions: ResourcePartitions<SpatialBuildPartition>;

	/**
	 * Independent layer for entries whose bounds may change frequently.
	 */
	readonly #moving: GridLayer3;

	/**
	 * Independent layer for infrequently changing entries, allowing unchanged static storage to be
	 * retained.
	 */
	readonly #stationary: GridLayer3;

	/**
	 * Thread-local traversal state for the moving layer.
	 */
	readonly #movingQueries: GridQueries3;

	/**
	 * Thread-local traversal state for the stationary layer.
	 */
	readonly #stationaryQueries: GridQueries3;

	/**
	 * Default reusable result buffers for public query methods.
	 */
	readonly #buffers = new SpatialQueryBuffers();

	/**
	 * Temporary handles for overlaps and page grouping. Cell-based frustum
	 * queries reuse the same storage as a bit per row in the current layer.
	 */
	readonly #scratch = new SpatialResultBuffer();

	/** Reusable distance bound and closest handle shared by the nearest layer searches. */
	readonly #nearestHit: NearestHit3 = { handle: -1, distance: Infinity };

	/**
	 * Publication revision followed by the last change revision for each layer.
	 * An inactive camera may miss several publications between queries.
	 */
	#clock = new Float64Array(allocateGridBuffer(3 * Float64Array.BYTES_PER_ELEMENT));

	/**
	 * Shared storage replacements awaiting publication at the next maintenance boundary.
	 */
	#pending?: PackedGrid3Change[];

	/**
	 * Reusable match counts indexed by source page during result grouping.
	 */
	#pageCounts = new Uint32Array(0);

	/**
	 * Indices of source pages touched by the current grouping operation.
	 */
	#pageOrder = new Uint32Array(0);

	/**
	 * Next row-write offset for each partially matched page, or a sentinel for whole-page matches.
	 */
	#pageOffsets = new Uint32Array(0);

	/**
	 * Creates an index over the moving and stationary ECS sources.
	 *
	 * @param rows - Worker-local source views injected by the spatial plugin.
	 * @param options - Grid cell configuration.
	 */
	constructor(rows: SpatialRows<Bounds3Columns>, options: PackedGrid3Options) {
		assert(
			Number.isFinite(options.cellSize) && options.cellSize > 0,
			'Spatial grid cell size must be positive and finite'
		);
		assert(options.bounds, 'Spatial grid bounds must be provided');
		const region = new GridRegion3(options.bounds, options.cellSize);
		this.#moving = new GridLayer3(rows.moving, options.cellSize, region, (change) =>
			this.#publish({ layer: 0, change })
		);
		this.#stationary = new GridLayer3(rows.stationary, options.cellSize, region, (change) =>
			this.#publish({ layer: 1, change })
		);
		this.#movingQueries = new GridQueries3(this.#moving);
		this.#stationaryQueries = new GridQueries3(this.#stationary);
		this[gridFrustum] = {
			layers: [this.#movingQueries, this.#stationaryQueries],
			revision: (layer) => this.#clock[layer + 1],
			preferCells: (layer, planes, mask) => this.#preferCells(layer, planes, mask),
			append: (layer, planes, mask, out, matches, partitioned) =>
				this.#appendFrustumPages(layer, planes, mask, out, matches, partitioned)
		};

		const moving = this.#moving;
		const stationary = this.#stationary;
		const movingCollect = Array.from({ length: GRID_MAX_PARTITIONS }, (_, i) => ({
			collect: () => moving.collect(i)
		}));
		const stationaryCollect = Array.from({ length: GRID_MAX_PARTITIONS }, (_, i) => ({
			collect: () => stationary.collect(i)
		}));
		const movingBuild = Array.from({ length: GRID_MAX_PARTITIONS }, (_, i) => ({
			build: () => moving.build(i)
		}));
		const stationaryBuild = Array.from({ length: GRID_MAX_PARTITIONS }, (_, i) => ({
			build: () => stationary.build(i)
		}));
		this.collectPartitions = {
			get length() {
				return moving.collectCount + stationary.collectCount;
			},
			at(index) {
				if (
					!Number.isInteger(index) ||
					index < 0 ||
					index >= moving.collectCount + stationary.collectCount
				) {
					return undefined;
				}
				return index < moving.collectCount
					? movingCollect[index]
					: stationaryCollect[index - moving.collectCount];
			}
		};
		this.buildPartitions = {
			get length() {
				return moving.buildCount + stationary.buildCount;
			},
			at(index) {
				if (
					!Number.isInteger(index) ||
					index < 0 ||
					index >= moving.buildCount + stationary.buildCount
				) {
					return undefined;
				}
				return index < moving.buildCount
					? movingBuild[index]
					: stationaryBuild[index - moving.buildCount];
			}
		};
	}

	/**
	 * Number of indexed entries in the current publication across both layers.
	 */
	public get count(): number {
		return this.#moving.count + this.#stationary.count;
	}

	/**
	 * Revision of the completed spatial publication. Handles and result buffers are valid for this
	 * revision, and must be obtained again after a newer publication.
	 */
	public get revision(): number {
		return this.#clock[0];
	}

	/**
	 * Initializes the main-thread publication clock and layer storage. ECS resource synchronization
	 * distributes the shared views to worker-local instances.
	 */
	public init(): void {
		this.#publish({ clock: this.#clock });
		this.#moving.init();
		this.#stationary.init();
	}

	/**
	 * Reads source identities and revisions on main, plans collection jobs and ensures the handle
	 * space can represent both layers.
	 * @param workers - Available ECS execution threads.
	 */
	public prepare(workers = 1): void {
		assert(Number.isSafeInteger(workers) && workers >= 1, 'Invalid spatial worker count');
		this.#moving.prepare(workers);
		this.#stationary.prepare(workers);
		assert(this.count <= UINT32_MAX, 'Spatial grid handle capacity exceeded');
	}

	/**
	 * Assigns disjoint worker ranges for incremental edits or a full rebuild of each changed
	 * layer. Unchanged layers retain their previous storage.
	 */
	public merge(): void {
		this.#moving.merge();
		this.#stationary.merge();
	}

	/**
	 * Completes publication after every packing job has finished. The revision advances when any
	 * indexed membership, bounds or category changed, including changes within the same cell.
	 */
	public finish(): void {
		if (this.#moving.changed || this.#stationary.changed) {
			const revision = ++this.#clock[0];
			if (this.#moving.changed) {
				this.#clock[1] = revision;
			}
			if (this.#stationary.changed) {
				this.#clock[2] = revision;
			}
		}
	}

	/**
	 * Returns and clears the shared-buffer replacements queued during maintenance.
	 *
	 * @returns Pending storage updates, or undefined when no buffers changed.
	 */
	public drainChanges(): readonly PackedGrid3Change[] | undefined {
		const pending = this.#pending;
		this.#pending = undefined;
		return pending;
	}

	/**
	 * Attaches the current worker-local instance to the shared storage of the main index.
	 *
	 * @param changes - Ordered storage replacements from the completed maintenance stage.
	 */
	public applyChanges(changes: readonly PackedGrid3Change[]): void {
		for (const change of changes) {
			if ('clock' in change) {
				this.#clock = change.clock;
			} else {
				const layer = change.layer === 0 ? this.#moving : this.#stationary;
				layer.applyChanges(change.change);
			}
		}
	}

	/**
	 * Resolves an index-local handle to a complete ECS entity ID.
	 *
	 * @param handle - Handle from a query against the current published revision.
	 * @returns The entity ID, or NIL_ID when the handle is outside the current index.
	 */
	public getEntity(handle: number): EntityId {
		if (!Number.isInteger(handle) || handle < 0 || handle >= this.count) {
			return NIL_ID;
		}
		const moving = this.#moving;
		return handle < moving.count
			? moving.rows.ids[handle]
			: this.#stationary.rows.ids[handle - moving.count];
	}

	/**
	 * Finds the entity whose published bounds are closest to a point within the search radius.
	 * Distance is measured to the closest point of the box and is zero inside it.
	 * The cells closest to the search center are visited first, allowing each
	 * closer hit to eliminate distant cells from the traversal.
	 *
	 * @param x - Search center X coordinate.
	 * @param y - Search center Y coordinate.
	 * @param z - Search center Z coordinate.
	 * @param radius - Maximum distance in world units.
	 * @param mask - Category mask accepted by the search.
	 * @returns The closest entity ID, or NIL_ID if no bounds match. Equal distances are resolved by
	 *   handle order.
	 */
	public nearest(
		x: number,
		y: number,
		z: number,
		radius: number,
		mask: number = SpatialMask.All
	): EntityId {
		validRadius(x, y, z, radius);
		const hit = this.#nearestHit;
		const squared = radius * radius;
		const linear = !Number.isFinite(squared) || (squared === 0 && radius > 0);
		hit.handle = -1;
		hit.distance = linear ? radius : squared;
		this.#movingQueries.nearest(x, y, z, radius, mask, 0, hit, linear);
		this.#stationaryQueries.nearest(x, y, z, radius, mask, this.#moving.count, hit, linear);
		return hit.handle < 0 ? NIL_ID : this.getEntity(hit.handle);
	}

	/**
	 * Finds published bounds intersecting a sphere. Multi-cell entries appear once in the result.
	 *
	 * @param x - Sphere center X coordinate.
	 * @param y - Sphere center Y coordinate.
	 * @param z - Sphere center Z coordinate.
	 * @param radius - Nonnegative search radius in world units.
	 * @param mask - Category mask accepted by the search.
	 * @param out - Optional caller-owned result buffer, otherwise the reusable default for this
	 *   instance.
	 * @returns Reusable handles for matching entries, stamped with the current publication
	 *   revision.
	 */
	public queryRadius(
		x: number,
		y: number,
		z: number,
		radius: number,
		mask: number = SpatialMask.All,
		out = this.#buffers.matches
	): SpatialResultBuffer {
		validRadius(x, y, z, radius);
		out.reset(this.revision);
		this.#radius(x, y, z, radius, mask, out);
		return out;
	}

	/**
	 * Finds published bounds overlapping or touching an axis-aligned query box.
	 *
	 * @param bounds - Inclusive search bounds in world coordinates.
	 * @param mask - Category mask accepted by the search.
	 * @param out - Optional reusable output buffer.
	 * @returns A revision-stamped buffer of unique matching handles.
	 */
	public queryAabb(
		bounds: Bounds3,
		mask: number = SpatialMask.All,
		out = this.#buffers.matches
	): SpatialResultBuffer {
		const { minX, minY, minZ, maxX, maxY, maxZ } = bounds;
		validBox(minX, minY, minZ, maxX, maxY, maxZ);
		out.reset(this.revision);
		this.#aabb(minX, minY, minZ, maxX, maxY, maxZ, mask, out);
		return out;
	}

	/**
	 * Resolves the nearest entity for each input search, using the same distance and category rules
	 * as nearest().
	 *
	 * @param count - Number of active input rows.
	 * @param searches - Aligned center and radius columns.
	 * @param masks - Optional common category mask or one mask per input row.
	 * @param out - Destination entity column, with capacity for count entries.
	 * @returns The output column containing one entity ID or NIL_ID for each input row.
	 */
	public nearestBatch(
		count: number,
		searches: Radius3Columns,
		masks?: SpatialQueryMasks,
		out: SpatialEntityColumn = this.#buffers.nearest(count)
	): SpatialEntityColumn {
		assert(Number.isSafeInteger(count) && count >= 0, 'Invalid spatial query count');
		const { x, y, z, radius } = searches;
		for (let row = 0; row < count; row++) {
			out[row] = this.nearest(x[row], y[row], z[row], radius[row], queryMask(masks, row));
		}
		return out;
	}

	/**
	 * Performs a batch of spherical searches, appending unique matches per input into compressed
	 * row ranges.
	 *
	 * @param count - Number of active searches.
	 * @param searches - Aligned center and radius columns.
	 * @param masks - Optional common or per-row category masks.
	 * @param out - Optional reusable compressed result buffer.
	 * @returns Matches and offsets indexed by input row in the current publication.
	 */
	public queryRadii(
		count: number,
		searches: Radius3Columns,
		masks?: SpatialQueryMasks,
		out = this.#buffers.batch
	): SpatialBatchResultBuffer {
		out.reset(this.revision, count);
		const { x, y, z, radius } = searches;
		for (let row = 0; row < count; row++) {
			validRadius(x[row], y[row], z[row], radius[row]);
			this.#radius(x[row], y[row], z[row], radius[row], queryMask(masks, row), out);
			out.offsets[row + 1] = out.count;
		}
		return out;
	}

	/**
	 * Performs a batch of axis-aligned overlap searches, writing compressed match ranges in input
	 * order.
	 *
	 * @param count - Number of active input boxes.
	 * @param bounds - Aligned minimum and maximum coordinate columns.
	 * @param masks - Optional common or per-row category masks.
	 * @param out - Optional reusable compressed result buffer.
	 * @returns Matches and offsets indexed by input row in the current publication.
	 */
	public queryAabbs(
		count: number,
		bounds: Bounds3Columns,
		masks?: SpatialQueryMasks,
		out = this.#buffers.batch
	): SpatialBatchResultBuffer {
		out.reset(this.revision, count);
		const { minX, minY, minZ, maxX, maxY, maxZ } = bounds;
		for (let row = 0; row < count; row++) {
			const ax = minX[row],
				ay = minY[row],
				az = minZ[row],
				bx = maxX[row],
				by = maxY[row],
				bz = maxZ[row];
			validBox(ax, ay, az, bx, by, bz);
			this.#aabb(ax, ay, az, bx, by, bz, queryMask(masks, row), out);
			out.offsets[row + 1] = out.count;
		}
		return out;
	}

	/**
	 * Enumerates unordered overlapping pairs using published bounds. Each pair is emitted once,
	 * with its lower handle first.
	 *
	 * @remarks Moving entries are checked against both layers. Stationary-to-stationary pairs are
	 *   included only when requested. Ownership ranges allow workers to process disjoint first
	 *   handles.
	 * @param options - Optional first-handle range, category filter, and static-pair inclusion.
	 * @param out - Optional reusable pair result buffer.
	 * @returns The matching handle pairs for the current publication.
	 */
	public queryOverlaps(
		options?: SpatialPairQuery,
		out = this.#buffers.pairs
	): SpatialPairResultBuffer {
		out.reset(this.revision);
		const start = options?.startHandle ?? 0;
		const end = options?.endHandle ?? 2 ** 32;
		assert(
			Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end >= start,
			'Invalid spatial handle range'
		);
		const mask = options?.mask ?? SpatialMask.All;
		const moving = this.#moving;
		const stationary = this.#stationary;
		const limit = Math.min(end, options?.includeStaticPairs ? this.count : moving.count);
		if (start >= limit || !mask) {
			return out;
		}
		// A large owner range amortizes a cell traversal across many potential pairs.
		// Small ranges retain direct per-owner lookup, especially for sparse grids.
		if (limit - start >= Math.max(64, moving.region.count / 4)) {
			this.#cellPairs(moving, moving, 0, 0, start, limit, mask, out);
			this.#cellPairs(moving, stationary, 0, moving.count, start, limit, mask, out);
			if (options?.includeStaticPairs) {
				this.#cellPairs(
					stationary,
					stationary,
					moving.count,
					moving.count,
					start,
					limit,
					mask,
					out
				);
			}
			this.#overflowPairs(moving, 0, start, limit, mask, true, out);
			this.#overflowPairs(
				stationary,
				moving.count,
				start,
				limit,
				mask,
				!!options?.includeStaticPairs,
				out
			);
			return out;
		}
		const scratch = this.#scratch;
		for (let handle = start; handle < limit; handle++) {
			const isMoving = handle < moving.count;
			const layer = isMoving ? moving : stationary;
			const row = isMoving ? handle : handle - moving.count;
			if (!(layer.rows.masks[row] & mask)) {
				continue;
			}
			const { minX, minY, minZ, maxX, maxY, maxZ } = layer.rows.bounds;
			const ax = minX[row],
				ay = minY[row],
				az = minZ[row],
				bx = maxX[row],
				by = maxY[row],
				bz = maxZ[row];
			scratch.reset(this.revision);
			if (isMoving) {
				this.#movingQueries.aabb(ax, ay, az, bx, by, bz, mask, 0, scratch, row + 1);
			}
			this.#stationaryQueries.aabb(
				ax,
				ay,
				az,
				bx,
				by,
				bz,
				mask,
				moving.count,
				scratch,
				isMoving ? 0 : row + 1
			);
			out.reserve(out.count + scratch.count);
			for (let i = 0; i < scratch.count; i++) {
				out.first[out.count] = handle;
				out.second[out.count++] = scratch.handles[i];
			}
		}
		return out;
	}

	/**
	 * Finds all published bounds intersecting the six supplied frustum half-spaces. Cell envelopes
	 * or page summaries reject groups of entries, and partial matches test their original bounds.
	 *
	 * @param planes - Six inward-facing plane equations in contiguous (x, y, z, d) order.
	 * @param mask - Category mask accepted by the search.
	 * @param out - Optional reusable flat result buffer.
	 * @returns Revision-stamped handles of visible entries.
	 */
	public queryFrustum(
		planes: ArrayLike<number>,
		mask: number = SpatialMask.All,
		out = this.#buffers.matches
	): SpatialResultBuffer {
		assert(planes.length >= 24, 'Spatial frustum requires six planes');
		out.reset(this.revision);
		this.#frustum(this.#movingQueries, 0, planes, mask, out);
		this.#frustum(this.#stationaryQueries, this.#moving.count, planes, mask, out);
		return out;
	}

	/**
	 * Finds the nearest intersection of a ray with published bounds. Intersections at the origin
	 * report zero distance.
	 *
	 * @param ray - Ray origin, direction and maximum ray parameter.
	 * @param mask - Category mask accepted by the search.
	 * @param out - Optional reusable hit object.
	 * @returns The closest hit or undefined when the ray misses.
	 */
	public raycast(
		ray: Ray3,
		mask: number = SpatialMask.All,
		out = this.#buffers.hit
	): RayHit | undefined {
		validRay(ray);
		out.distance = Infinity;
		out.handle = 0;
		this.#movingQueries.ray(ray, mask, 0, undefined, out);
		this.#stationaryQueries.ray(ray, mask, this.#moving.count, undefined, out);
		return Number.isFinite(out.distance) ? out : undefined;
	}

	/**
	 * Finds every published box intersected by a ray, including boxes stored outside the configured
	 * grid. Each handle is emitted once.
	 *
	 * @param ray - Ray origin, direction and maximum ray parameter.
	 * @param mask - Category mask accepted by the search.
	 * @param out - Optional reusable ray result buffer.
	 * @returns A buffer of matching handles and intersection parameters in traversal order.
	 */
	public raycastAll(
		ray: Ray3,
		mask: number = SpatialMask.All,
		out = this.#buffers.rays
	): RayResultBuffer {
		validRay(ray);
		out.reset(this.revision);
		this.#movingQueries.ray(ray, mask, 0, out);
		this.#stationaryQueries.ray(ray, mask, this.#moving.count, out);
		return out;
	}

	/**
	 * Finds spherical matches grouped by their original ECS pages. Entire matching pages are
	 * represented without individual row indices.
	 *
	 * @param x - Sphere center X coordinate.
	 * @param y - Sphere center Y coordinate.
	 * @param z - Sphere center Z coordinate.
	 * @param radius - Nonnegative radius in world units.
	 * @param mask - Category mask accepted by the search.
	 * @param out - Optional reusable page result buffer.
	 * @returns Page identities, membership revisions and partial-page row ranges.
	 */
	public queryRadiusPages(
		x: number,
		y: number,
		z: number,
		radius: number,
		mask: number = SpatialMask.All,
		out = this.#buffers.pages
	): SpatialPageResultBuffer {
		this.#requirePages();
		validRadius(x, y, z, radius);
		this.#scratch.reset(this.revision);
		this.#radius(x, y, z, radius, mask, this.#scratch);
		return this.#groupMatches(out);
	}

	/**
	 * Finds box matches grouped by their original ECS pages. Requires sources with stable page
	 * identities.
	 *
	 * @param bounds - Inclusive search box in world coordinates.
	 * @param mask - Category mask accepted by the search.
	 * @param out - Optional reusable page result buffer.
	 * @returns Page identities, membership revisions and partial-page row ranges.
	 */
	public queryAabbPages(
		bounds: Bounds3,
		mask: number = SpatialMask.All,
		out = this.#buffers.pages
	): SpatialPageResultBuffer {
		this.#requirePages();
		this.queryAabb(bounds, mask, this.#scratch);
		return this.#groupMatches(out);
	}

	/**
	 * Finds visible entries grouped by their original ECS pages. Fully contained pages with
	 * matching categories can be accepted without visiting individual rows.
	 *
	 * @param planes - Six inward-facing plane equations in contiguous (x, y, z, d) order.
	 * @param mask - Category mask accepted by the search.
	 * @param out - Optional reusable page result buffer.
	 * @returns Page identities, membership revisions and partial-page row ranges.
	 */
	public queryFrustumPages(
		planes: ArrayLike<number>,
		mask: number = SpatialMask.All,
		out = this.#buffers.pages
	): SpatialPageResultBuffer {
		this.#requirePages();
		assert(planes.length >= 24, 'Spatial frustum requires six planes');
		out.reset(this.revision);
		this.#frustumPages(this.#movingQueries, planes, mask, out);
		this.#frustumPages(this.#stationaryQueries, planes, mask, out);
		out.offsets[out.count] = out.rowCount;
		return out;
	}

	/**
	 * Releases shared index storage and reusable thread-local query buffers. Results retained from
	 * this instance become invalid.
	 */
	public dispose(): void {
		this.#moving.dispose();
		this.#stationary.dispose();
		this.#movingQueries.dispose();
		this.#stationaryQueries.dispose();
		this.#buffers.dispose();
		this.#scratch.dispose();
		this.#pending = undefined;
		this.#clock = new Float64Array(3);
		this.#pageCounts = new Uint32Array(0);
		this.#pageOrder = new Uint32Array(0);
		this.#pageOffsets = new Uint32Array(0);
	}

	/**
	 * Tests pair candidates in each shared cell. Packed rows within a layer are
	 * ordered by handle. At the first cell shared by both bounds, each axis is
	 * at the minimum of at least one entry. Their continuation bits never overlap there.
	 * Only the smaller handle owns a result in the requested partition.
	 *
	 * @param left - Layer containing the smaller handles.
	 * @param right - Layer containing the larger handles, possibly the same layer.
	 * @param leftBase - Offset of the left layer in the shared handle space.
	 * @param rightBase - Offset of the right layer in the shared handle space.
	 * @param start - Inclusive lower bound on pair ownership.
	 * @param limit - Exclusive upper bound on pair ownership.
	 * @param mask - Category filter applied to both entries.
	 * @param out - Reusable destination for unique pairs.
	 */
	#cellPairs(
		left: GridLayer3,
		right: GridLayer3,
		leftBase: number,
		rightBase: number,
		start: number,
		limit: number,
		mask: number,
		out: SpatialPairResultBuffer
	): void {
		if (
			leftBase >= limit ||
			leftBase + left.count <= start ||
			!right.count ||
			left.offsets.length === 1 ||
			right.offsets.length === 1
		) {
			return;
		}
		const same = left === right;
		const { packed: leftPacked } = left;
		const { offsets: rightOffsets, ends: rightEnds, packed: rightPacked } = right;
		const { bounds: a, masks: leftMasks } = left.rows;
		const { bounds: b, masks: rightMasks } = right.rows;
		// Restrict only the owner. A matching partner may be outside the worker's range.
		const rowStart = start - leftBase;
		const rowLimit = limit - leftBase;
		const starts = left.ownerStarts(rowStart);
		const ends = left.ownerEnds(rowLimit);
		const filtered = mask >>> 0 !== SpatialMask.All;
		const leftCells = filtered ? left.cachedMasks : undefined;
		const rightCells = filtered && !same ? right.cachedMasks : undefined;
		// An all-category query still excludes rows with a zero mask.
		const acceptAll = !filtered && !right.pages.hasZeroMask.includes(1);
		for (let cell = 0; cell < rightOffsets.length - 1; cell++) {
			const first = starts[cell];
			const otherFirst = rightOffsets[cell],
				otherEnd = rightEnds[cell];
			const end = same ? Math.min(ends[cell], otherEnd - 1) : ends[cell];
			if (first >= end || otherFirst === otherEnd) {
				continue;
			}
			if (leftCells?.excludes(cell, mask) || rightCells?.excludes(cell, mask)) {
				continue;
			}
			for (let i = first; i < end; i++) {
				const entry = leftPacked[i];
				const row = gridRow(entry);
				if (row >= rowLimit) {
					break;
				}
				if (!(leftMasks[row] & mask) || row < rowStart) {
					continue;
				}
				const ax = a.minX[row],
					ay = a.minY[row],
					az = a.minZ[row];
				const bx = a.maxX[row],
					by = a.maxY[row],
					bz = a.maxZ[row];
				const continuation = entry & 7;
				for (let j = same ? i + 1 : otherFirst; j < otherEnd; j++) {
					const otherEntry = rightPacked[j];
					const other = gridRow(otherEntry);
					if (
						(continuation & otherEntry) === 0 &&
						(acceptAll || rightMasks[other] & mask) &&
						ax <= b.maxX[other] &&
						bx >= b.minX[other] &&
						ay <= b.maxY[other] &&
						by >= b.minY[other] &&
						az <= b.maxZ[other] &&
						bz >= b.minZ[other]
					) {
						out.reserve(out.count + 1);
						out.first[out.count] = leftBase + row;
						out.second[out.count++] = rightBase + other;
					}
				}
			}
		}
	}

	/**
	 * Completes the cell-pair traversal with bounds stored outside the packed grid.
	 * Each overflow entry searches both relevant layers. For two overflow entries
	 * the smaller handle performs the search, preventing duplicate results even
	 * when the query's owner range excludes the searching entry.
	 *
	 * @param layer - Layer whose overflow entries will initiate searches.
	 * @param base - Offset of the layer in the shared handle space.
	 * @param start - Inclusive lower bound on pair ownership.
	 * @param limit - Exclusive upper bound on pair ownership.
	 * @param mask - Category filter applied to both entries.
	 * @param includeStationary - Whether the search may include stationary entries.
	 * @param out - Reusable destination for unique pairs.
	 */
	#overflowPairs(
		layer: GridLayer3,
		base: number,
		start: number,
		limit: number,
		mask: number,
		includeStationary: boolean,
		out: SpatialPairResultBuffer
	): void {
		const moving = this.#moving;
		const stationary = this.#stationary;
		const scratch = this.#scratch;
		const { bounds, masks } = layer.rows;
		const { minX, minY, minZ, maxX, maxY, maxZ } = bounds;
		for (let i = 0; i < layer.overflowCount; i++) {
			const row = layer.overflow[i];
			const handle = base + row;
			if (!(masks[row] & mask)) {
				continue;
			}
			scratch.reset(this.revision);
			const ax = minX[row],
				ay = minY[row],
				az = minZ[row];
			const bx = maxX[row],
				by = maxY[row],
				bz = maxZ[row];
			this.#movingQueries.aabb(ax, ay, az, bx, by, bz, mask, 0, scratch);
			if (includeStationary) {
				this.#stationaryQueries.aabb(ax, ay, az, bx, by, bz, mask, moving.count, scratch);
			}
			for (let j = 0; j < scratch.count; j++) {
				const other = scratch.handles[j];
				const first = Math.min(handle, other);
				if (handle === other || first < start || first >= limit) {
					continue;
				}
				const otherIsOverflow =
					other < moving.count
						? moving.rows.cellStarts[other] === GRID_OVERFLOW
						: stationary.rows.cellStarts[other - moving.count] === GRID_OVERFLOW;
				if (otherIsOverflow && other < handle) {
					continue;
				}
				out.reserve(out.count + 1);
				out.first[out.count] = first;
				out.second[out.count++] = Math.max(handle, other);
			}
		}
	}

	/**
	 * Queues a storage replacement for publication at the next maintenance boundary.
	 *
	 * @param change - Layer or revision-clock buffer replacement.
	 */
	#publish(change: PackedGrid3Change): void {
		(this.#pending ??= []).push(change);
	}

	/**
	 * Appends exact spherical matches from the moving and stationary layers to a common output
	 * buffer. Stationary handles are offset by the moving row count.
	 */
	#radius(
		x: number,
		y: number,
		z: number,
		radius: number,
		mask: number,
		out: SpatialResultBuffer
	): void {
		this.#movingQueries.radius(x, y, z, radius, mask, 0, out);
		this.#stationaryQueries.radius(x, y, z, radius, mask, this.#moving.count, out);
	}

	/**
	 * Appends exact overlapping bounds from both layers to a common output buffer, preserving the
	 * shared handle space.
	 */
	#aabb(
		minX: number,
		minY: number,
		minZ: number,
		maxX: number,
		maxY: number,
		maxZ: number,
		mask: number,
		out: SpatialResultBuffer
	): void {
		this.#movingQueries.aabb(minX, minY, minZ, maxX, maxY, maxZ, mask, 0, out);
		this.#stationaryQueries.aabb(
			minX,
			minY,
			minZ,
			maxX,
			maxY,
			maxZ,
			mask,
			this.#moving.count,
			out
		);
	}

	/**
	 * Selects cell traversal when many rows need individual plane tests. A narrow
	 * view can skip most of the occupied cells even if some pages span the view.
	 *
	 * @param layer - Layer whose page and cell summaries are classified.
	 * @param planes - Frustum plane equations.
	 * @param mask - Accepted categories.
	 * @returns Whether cell traversal is estimated to be cheaper than page-by-page traversal.
	 */
	#preferCells(layer: GridLayer3, planes: ArrayLike<number>, mask: number): boolean {
		const { count, extent, offsets, span, pageCount, pages } = layer;
		const volume =
			(extent[3] - extent[0] + 1) * (extent[4] - extent[1] + 1) * (extent[5] - extent[2] + 1);
		if (
			count < 4096 ||
			!offsets[offsets.length - 1] ||
			// Hierarchical rejection skips groups of cells. Even one row per
			// occupied-region cell can beat testing every row of a partial page.
			volume > count ||
			span[0] > 4 ||
			span[1] > 4 ||
			span[2] > 4
		) {
			return false;
		}
		// Whole pages are cheap to publish. A view that misses most pages
		// can still leave many scattered rows on its boundary. Prefer cells
		// earlier there, provided the partial rows justify walking the grid
		// and checking every overflow entry.
		const half = count / 2;
		const narrowLimit = Math.min(half, Math.max(4096, count / 4, volume * 2 + layer.overflowCount));
		let partial = 0;
		let outside = 0;
		let resolved = 0;
		for (let page = 0; page < pageCount; page++) {
			const rows = pages.counts[page];
			const active = pages.anyMask[page] & mask ? classifyFrustum(planes, pages.bounds, page) : 0;
			if (active > 0) {
				partial += rows;
				if (partial > half) {
					return true;
				}
			} else {
				resolved += rows;
				if (active < 0) {
					outside += rows;
				}
				if (count - resolved <= narrowLimit || resolved - outside >= half) {
					return false;
				}
			}
			if (outside >= half && partial > narrowLimit) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Appends visible handles from one layer, choosing page or cell traversal according to the
	 * current geometry and query.
	 */
	#frustum(
		queries: GridQueries3,
		base: number,
		planes: ArrayLike<number>,
		mask: number,
		out: SpatialResultBuffer
	): void {
		const layer = queries.layer;
		if (this.#preferCells(layer, planes, mask)) {
			queries.frustum(planes, mask, base, out);
			return;
		}
		const { pages, rows, pageCount } = layer;
		for (let page = 0; page < pageCount; page++) {
			if (!(pages.anyMask[page] & mask)) {
				continue;
			}
			const active = classifyFrustum(planes, pages.bounds, page);
			if (active < 0) {
				continue;
			}
			const start = pages.starts[page];
			const end = start + pages.counts[page];
			const unfiltered = matchesPageMask(pages, page, mask);
			if (active === 0) {
				let write = out.count;
				out.reserve(write + pages.counts[page]);
				const handles = out.handles;
				if (unfiltered) {
					for (let row = start; row < end; row++) {
						handles[write++] = base + row;
					}
				} else {
					write = appendMaskedRows(rows.masks, mask, start, end, handles, write, base);
				}
				out.count = write;
				continue;
			}
			for (let row = start; row < end; row++) {
				if (
					(unfiltered || rows.masks[row] & mask) &&
					intersectsFrustum(planes, rows.bounds, row, active)
				) {
					out.reserve(out.count + 1);
					out.handles[out.count++] = base + row;
				}
			}
		}
	}

	/**
	 * Requires both data sources to expose world-local page identities and membership revisions
	 * before a page query can be resolved.
	 */
	#requirePages(): void {
		assert(
			this.#moving.pageAware && this.#stationary.pageAware,
			'Spatial page queries require page-aware sources'
		);
	}

	/**
	 * Converts flat matches into compressed page results while preserving the original source row
	 * indices.
	 *
	 * @param out - Reusable page result buffer.
	 * @returns The populated page result for the current revision.
	 */
	#groupMatches(out: SpatialPageResultBuffer): SpatialPageResultBuffer {
		out.reset(this.revision);
		const { handles, count } = this.#scratch;
		const moving = this.#moving;
		let split = 0;
		while (split < count && handles[split] < moving.count) {
			split++;
		}
		this.#groupLayer(moving, 0, handles, 0, split, out);
		this.#groupLayer(this.#stationary, moving.count, handles, split, count, out);
		return out;
	}

	/**
	 * Groups one layer's matching handles by original page with reusable counts and offsets. Fully
	 * matching pages omit their row lists.
	 *
	 * @param layer - Layer containing the source-page metadata.
	 * @param base - Offset of this layer in the shared handle space.
	 * @param handles - Flat matching handle column.
	 * @param start - First matching handle index in the column.
	 * @param end - Exclusive end of this layer's matches in the column.
	 * @param out - Page result receiving the compressed matches.
	 */
	#groupLayer(
		layer: GridLayer3,
		base: number,
		handles: Uint32Array,
		start: number,
		end: number,
		out: SpatialPageResultBuffer
	): void {
		if (start === end) {
			return;
		}
		if (layer.pageCount > this.#pageCounts.length) {
			const capacity = gridCapacity(layer.pageCount, this.#pageCounts.length);
			this.#pageCounts = new Uint32Array(capacity);
			this.#pageOrder = new Uint32Array(capacity);
			this.#pageOffsets = new Uint32Array(capacity);
		}
		const counts = this.#pageCounts;
		const order = this.#pageOrder;
		const offsets = this.#pageOffsets;
		const indices = layer.rows.pageIndices;
		const pages = layer.pages;
		let touched = 0;
		for (let i = start; i < end; i++) {
			const page = indices[handles[i] - base];
			if (counts[page]++ === 0) {
				order[touched++] = page;
			}
		}
		out.reservePages(out.count + touched);
		let next = out.rowCount;
		for (let i = 0; i < touched; i++) {
			const page = order[i];
			const whole = counts[page] === pages.counts[page];
			this.#writePage(out, layer, page, whole, next);
			offsets[page] = whole ? WHOLE_PAGE : next;
			if (!whole) {
				next += counts[page];
			}
			counts[page] = 0;
		}
		out.reserveRows(next);
		for (let i = start; i < end; i++) {
			const row = handles[i] - base;
			const page = indices[row];
			if (offsets[page] !== WHOLE_PAGE) {
				out.rows[offsets[page]++] = row - pages.starts[page];
			}
		}
		out.rowCount = next;
		out.offsets[out.count] = next;
	}

	/**
	 * Appends the source identity and expected membership revision of a matching page.
	 *
	 * @param out - Page result buffer.
	 * @param layer - Layer providing page metadata.
	 * @param page - Layer-local page index.
	 * @param whole - Whether every source row matches.
	 * @param offset - Start of this page's partial result row range.
	 */
	#writePage(
		out: SpatialPageResultBuffer,
		layer: GridLayer3,
		page: number,
		whole: boolean,
		offset: number
	): void {
		const index = out.count++;
		out.tableIds[index] = layer.pages.tableIds[page];
		out.pageIds[index] = layer.pages.pageIds[page];
		out.membershipRevisions[index] = layer.pages.membership[page];
		out.wholePages[index] = whole ? 1 : 0;
		out.offsets[index] = offset;
	}

	/**
	 * Appends visible pages from one layer. Accepts wholly contained pages directly or groups cell
	 * matches when source pages are poorly aligned with spatial locality.
	 */
	#frustumPages(
		queries: GridQueries3,
		planes: ArrayLike<number>,
		mask: number,
		out: SpatialPageResultBuffer
	): void {
		const layer = queries.layer;
		let visible: Uint32Array | undefined;
		if (this.#preferCells(layer, planes, mask)) {
			// A bit per row lets the page pass read cell matches in source order
			// without scattering a potentially large list of handles by page.
			const words = Math.ceil(layer.count / 32);
			this.#scratch.reset(this.revision);
			this.#scratch.reserve(words);
			visible = this.#scratch.handles;
			visible.fill(0, 0, words);
			queries.frustum(planes, mask, 0, visible);
		}
		this.#appendFrustumPages(layer, planes, mask, out, visible);
	}

	/**
	 * Publishes one layer in source order. A partitioned bitmap has one padding
	 * word per boundary, and partitions always start on an ECS page boundary.
	 * Mixed sources can supply cached page matches for a layer whose page
	 * bounds are more selective than its cells. Replay coverage even for misses.
	 */
	#appendFrustumPages(
		layer: GridLayer3,
		planes: ArrayLike<number>,
		mask: number,
		out: SpatialPageResultBuffer,
		matches?: Uint32Array | SpatialPageResultBuffer,
		partitioned = false
	): void {
		const { pages, rows, pageCount } = layer;
		const breaks = layer.ranges.pageStarts;
		const visible = matches instanceof Uint32Array ? matches : undefined;
		const cached = matches instanceof Uint32Array ? undefined : matches;
		let hit = 0;
		let partition = 0;
		for (let page = 0; page < pageCount; page++) {
			if (!(pages.anyMask[page] & mask)) {
				continue;
			}
			const unfiltered = matchesPageMask(pages, page, mask);
			if (out.coverPage && unfiltered) {
				out.coverPage(
					pages.tableIds[page],
					pages.pageIds[page],
					pages.counts[page],
					pages.membership[page]
				);
			}
			if (cached) {
				if (
					hit < cached.count &&
					cached.tableIds[hit] === pages.tableIds[page] &&
					cached.pageIds[hit] === pages.pageIds[page]
				) {
					const offset = out.rowCount;
					const end = cached.offsets[hit + 1];
					out.reserveRows(offset + end - cached.offsets[hit]);
					for (let i = cached.offsets[hit]; i < end; i++) {
						out.rows[out.rowCount++] = cached.rows[i];
					}
					out.reservePages(out.count + 1);
					this.#writePage(out, layer, page, !!cached.wholePages[hit], offset);
					hit++;
				}
				continue;
			}

			const active = visible ? 0 : classifyFrustum(planes, pages.bounds, page);
			if (active < 0) {
				continue;
			}
			const offset = out.rowCount;
			let whole = !visible && active === 0 && unfiltered;
			if (!whole) {
				const start = pages.starts[page];
				const count = pages.counts[page];
				const end = start + count;
				if (visible) {
					out.reserveRows(offset + count);
					if (partitioned) {
						while (page >= breaks[partition + 1]) {
							partition++;
						}
					}
					const shift = partition * 32;
					out.rowCount = appendVisibleRows(visible, start + shift, end + shift, out.rows, offset);
				} else if (active === 0) {
					out.reserveRows(offset + count);
					out.rowCount = appendMaskedRows(
						rows.masks,
						mask,
						start,
						end,
						out.rows,
						offset,
						-start
					);
				} else {
					for (let row = start; row < end; row++) {
						if (
							(unfiltered || rows.masks[row] & mask) &&
							intersectsFrustum(planes, rows.bounds, row, active)
						) {
							out.reserveRows(out.rowCount + 1);
							out.rows[out.rowCount++] = row - start;
						}
					}
				}
				if (out.rowCount === offset) {
					continue;
				}
				whole = out.rowCount - offset === count;
				if (whole) {
					out.rowCount = offset;
				}
			}
			out.reservePages(out.count + 1);
			this.#writePage(out, layer, page, whole, offset);
		}
	}
}
