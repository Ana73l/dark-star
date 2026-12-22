import { assert, type ResourcePartitions } from '@dark-star/ecs';

import { SpatialPageResultBuffer } from '../../query-results/spatial-page-result-buffer';
import { SpatialMask } from '../../spatial-category';
import { FrustumPages3 } from '../../spatial3/frustum3';
import type { SpatialRuntime3 } from '../../spatial3/spatial-structure3';

import { GRID_MAX_PARTITIONS, type GridLayer3 } from './grid-layer3';
import type { GridQueries3 } from './grid-queries3';
import { allocateGridBuffer, gridCapacity } from './grid-storage3';

/** @internal Optional packed-grid capability. Other structures keep their synchronous query. */
export const gridFrustum = Symbol('gridFrustum');

/** @internal Worker-local kernels and main-thread page publication for a packed index. */
export interface GridFrustum3 {
	readonly layers: readonly [GridQueries3, GridQueries3];
	revision(layer: number): number;
	preferCells(layer: GridLayer3, planes: Float64Array, mask: number): boolean;
	append(
		layer: GridLayer3,
		planes: Float64Array,
		mask: number,
		out: SpatialPageResultBuffer,
		matches?: Uint32Array | SpatialPageResultBuffer,
		partitioned?: boolean
	): void;
}

type Index = SpatialRuntime3 & { readonly [gridFrustum]?: GridFrustum3 };

/** Six normalized inward-facing planes and the independent filters for one view. */
export interface FrustumView3 {
	readonly planes: ArrayLike<number>;
	/** Expand each plane by this world-space distance. Defaults to zero. */
	readonly padding?: number;
	/** Include bounds sharing any requested category. Defaults to all categories. */
	readonly mask?: number;
}

/** One disjoint range of a published index. Invoke once per scheduled partition. */
export interface FrustumPartition3 {
	/** Test this range against the same published index that prepared the batch. */
	query(index: SpatialRuntime3): void;
}

interface SharedView {
	planes: Float64Array;
	bits: Uint32Array[];
}

interface SharedBatch {
	/** Active length followed by records containing view, layer, partition and category mask. */
	jobs: Uint32Array;
	views: SharedView[];
}

interface CachedView {
	result: FrustumPages3;
	padding: number;
	mask: number;
	revisions: number[];
	partitions: number[];
	pages: SpatialPageResultBuffer[];
	dirty: boolean;
}

// Repeated cell-envelope tests and dispatch dominate small layers.
const PARALLEL_ROWS = 131_072;
const JOB_WORDS = 4;

/**
 * Reusable page visibility for multiple views of a single published index.
 *
 * @remarks
 * Register as a worker-capable resource. On main, call `prepare` after the
 * index publishes. Run `query(index)` on each resource partition in parallel,
 * then call `finish` on main before reading the results in input order.
 * Keep the index unchanged between these stages. Small queries run locally,
 * and identical views reuse unchanged layers even after a gap between queries.
 * Each result belongs to the batch and remains valid until the next prepare.
 */
export class FrustumQueryBatch3 {
	readonly #cache: CachedView[] = [];
	readonly #work: FrustumPartition3[] = [];
	#shared: SharedBatch = { jobs: new Uint32Array(1), views: [] };
	#pending = false;
	#count = 0;
	#index?: Index;
	#revision = -1;

	/** The ECS reads the active job count on main and resolves each job on its executing thread. */
	public readonly partitions: ResourcePartitions<FrustumPartition3>;

	/** Creates an empty batch. Storage grows on demand and is reused across ticks. */
	public constructor() {
		const batch = this;
		this.partitions = {
			get length() {
				return batch.#shared.jobs[0];
			},
			at: (i) => i >= 0 && i < this.#shared.jobs[0] ? this.#work[i] : undefined
		};
	}

	/**
	 * Snapshots the view parameters and schedules only invalidated grid ranges.
	 * The input array and plane columns can be reused as soon as this returns.
	 */
	public prepare(index: SpatialRuntime3, views: readonly FrustumView3[]): void {
		if (index !== this.#index) {
			this.dispose();
			this.#index = index;
		}
		const grid = this.#index[gridFrustum];
		this.#count = views.length;
		this.#revision = index.revision;
		this.#reserve(index, views.length);
		const { jobs } = this.#shared;
		jobs[0] = 0;

		for (let v = 0; v < views.length; v++) {
			const { planes, padding = 0, mask = SpatialMask.All } = views[v];
			assert(planes.length === 24, 'Expected six frustum planes');
			assert(Number.isFinite(padding) && padding >= 0, 'Invalid frustum padding');
			const state = this.#cache[v];
			const view = this.#shared.views[v];
			let same = state.padding === padding && state.mask === mask && !state.dirty;
			for (let i = 0; i < 24; i++) {
				const value = planes[i] + (i % 4 === 3 ? padding : 0);
				same &&= view.planes[i] === value;
				view.planes[i] = value;
			}
			state.padding = padding;
			state.mask = mask;
			state.dirty = false;
			if (!grid) {
				state.result.query(planes, padding, mask);
				continue;
			}

			this.#prepareView(grid, state, v, same);
		}
	}

	/** Publishes visible rows in source order without merging worker-local bitmaps. */
	public finish(): void {
		const index = this.#index;
		assert(index && index.revision === this.#revision, 'Visibility requires a stable spatial index');
		const grid = index[gridFrustum];
		if (!grid) {
			return;
		}

		for (let v = 0; v < this.#count; v++) {
			const state = this.#cache[v];
			if (!state.dirty) {
				continue;
			}
			const { result, mask, partitions } = state;
			const { planes, bits } = this.#shared.views[v];
			result.reset(this.#revision, state.padding);
			for (let k = 0; k < grid.layers.length; k++) {
				const { layer } = grid.layers[k];
				if (layer.count) {
					const pages = state.pages[k];
					const cached = pages?.revision === state.revisions[k] ? pages : undefined;
					const matches = partitions[k] ? bits[k] : cached;
					grid.append(layer, planes, mask, result, matches, partitions[k] > 1);
				}
			}
			result.offsets[result.count] = result.rowCount;
			state.dirty = false;
		}
	}

	/** Returns a completed, independently reusable page result for an active view. */
	public result(view: number): FrustumPages3 {
		assert(Number.isInteger(view) && view >= 0 && view < this.#count, 'Invalid frustum view');
		const state = this.#cache[view];
		assert(!state.dirty, 'Finish visibility before reading results');
		return state.result;
	}

	/** @internal Publishes only replacement shared columns. Ordinary ticks need no resource change payload. */
	public drainChanges(): SharedBatch | undefined {
		if (this.#pending) {
			this.#pending = false;
			return this.#shared;
		}
	}

	/** @internal Binds worker jobs to shared buffers, keeping all grid references local to the executing thread. */
	public applyChanges(shared: SharedBatch): void {
		this.#shared = shared;
		const capacity = (shared.jobs.length - 1) / JOB_WORDS;
		while (this.#work.length < capacity) {
			const offset = 1 + this.#work.length * JOB_WORDS;
			this.#work.push({ query: (index) => this.#execute(index, offset) });
		}
	}

	/** Releases retained camera, bitmap and page storage. */
	public dispose(): void {
		for (const state of this.#cache) {
			state.result.dispose();
		}
		this.#cache.length = 0;
		this.#work.length = 0;
		this.#count = 0;
		this.#index = undefined;
		this.#shared = { jobs: new Uint32Array(1), views: [] };
		this.#pending = false;
	}

	/** Allocates metadata only when the high-water mark for simultaneous views increases. */
	#reserve(index: Index, count: number): void {
		if (count <= this.#cache.length) {
			return;
		}
		const { views } = this.#shared;
		while (views.length < count) {
			views.push({
				planes: new Float64Array(allocateGridBuffer(24 * 8)),
				bits: [new Uint32Array(), new Uint32Array()]
			});
			this.#cache.push({
				result: new FrustumPages3(index),
				padding: 0,
				mask: SpatialMask.All,
				revisions: [-1, -1],
				partitions: [0, 0],
				pages: [],
				dirty: true
			});
		}
		const words = 1 + count * 2 * GRID_MAX_PARTITIONS * JOB_WORDS;
		this.applyChanges({ jobs: new Uint32Array(allocateGridBuffer(words * 4)), views });
		this.#pending = true;
	}

	/** Plans each layer independently. Revisions detect changes even when a view skipped ticks. */
	#prepareView(grid: GridFrustum3, state: CachedView, v: number, same: boolean): void {
		const { jobs, views } = this.#shared;
		const view = views[v];
		const { mask } = state;
		const mixed = grid.layers[0].layer.count > 0 && grid.layers[1].layer.count > 0;
		for (let k = 0; k < grid.layers.length; k++) {
			const query: GridQueries3 = grid.layers[k];
			const layer: GridLayer3 = query.layer;
			assert(layer.pageAware, 'Spatial page queries require page-aware sources');
			const revision = grid.revision(k);
			if (
				same &&
				state.revisions[k] === revision &&
				(state.partitions[k] <= 1 || state.partitions[k] === layer.partitionCount) &&
				(!mixed || state.partitions[k] || state.pages[k]?.revision === revision)
			) {
				continue;
			}

			state.dirty = true;
			state.revisions[k] = revision;
			state.partitions[k] = 0;
			// For mixed sources a layer may use page traversal while its
			// sibling changes every tick. Retain the compact page matches
			// as well as the bitmaps used by cell traversal.
			if (!grid.preferCells(layer, view.planes, mask)) {
				if (mixed) {
					const pages = (state.pages[k] ??= new SpatialPageResultBuffer());
					pages.reset(revision);
					grid.append(layer, view.planes, mask, pages);
					pages.offsets[pages.count] = pages.rowCount;
				} else if (state.pages[k]) {
					state.pages[k].revision = -1;
				}
				continue;
			}

			const parts = layer.count >= PARALLEL_ROWS ? layer.partitionCount : 1;
			state.partitions[k] = parts;
			const words = Math.ceil(layer.count / 32) + parts - 1;
			let bits = view.bits[k];
			if (bits.length < words) {
				bits = new Uint32Array(allocateGridBuffer(gridCapacity(words, bits.length) * 4));
				view.bits[k] = bits;
				this.#pending = true;
			}

			if (parts === 1) {
				bits.fill(0, 0, words);
				query.frustum(view.planes, mask, 0, bits);
				continue;
			}

			for (let part = 0; part < parts; part++) {
				const offset = 1 + jobs[0]++ * JOB_WORDS;
				jobs[offset] = v;
				jobs[offset + 1] = k;
				jobs[offset + 2] = part;
				jobs[offset + 3] = mask;
			}
		}
	}

	/** Evaluates one range against the current worker's published cell slices. */
	#execute(index: Index, offset: number): void {
		const { jobs, views } = this.#shared;
		const view = views[jobs[offset]];
		const k = jobs[offset + 1];
		const grid = index[gridFrustum];
		assert(grid, 'Missing packed grid for visibility job');
		grid.layers[k].frustum(view.planes, jobs[offset + 3], 0, view.bits[k], jobs[offset + 2]);
	}
}
