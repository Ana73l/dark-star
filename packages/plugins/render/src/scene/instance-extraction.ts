import type { ResourcePartitions } from '@dark-star/ecs';
import type { FrustumPages3, FrustumQueryBatch3 } from '@dark-star/spatial';

import {
	FLOAT32_BYTES,
	INSTANCE_POSITION_FLOATS,
	ViewUniformOffset,
	type ModelBatch
} from '../graphics/frame';
import { FRUSTUM_PLANE_FLOATS } from '../matrix';
import type { MeshRows } from '../renderer.resource';
import type { CameraView } from './camera-view';
import {
	InstancePartition,
	Projection,
	Range,
	Stat,
	State,
	type InstanceLayer,
	type InstanceWork
} from './instance-partition';
import { Change, type MeshPages } from './mesh-pages';

// Count mesh/view pairs. Use a lower exit threshold so a fluctuating
// population does not keep rebuilding the two instance layouts.
const ENTER_COMPACT = 65_536;
const EXIT_COMPACT = 49_152;
const ENTER_TRANSLATION = 98_304;
const EXIT_TRANSLATION = 65_536;
// Hysteresis keeps brief changes in the moving population from switching layouts.
const SPARSE_FRAMES = 24;
const ENTER_INCREMENTAL = 0.2;
const EXIT_INCREMENTAL = 1 / 3;
const ROWS_PER_JOB = 4_096;
const MIN_CANDIDATES = 2 * ROWS_PER_JOB;
const RETAINED_SCRATCH_FLOATS = 65_536;
const UINT8_MAX = 0xff;
const UINT16_MAX = 0xffff;

const integers = (length: number) => new Uint32Array(new SharedArrayBuffer(length * 4));
const floats = (length: number) => new Float32Array(new SharedArrayBuffer(length * 4));
const capacity = (count: number) => 2 ** Math.ceil(Math.log2(count));

const createLayer = (): InstanceLayer => ({
	state: integers(State.Size),
	planes: floats(FRUSTUM_PLANE_FLOATS),
	eye: floats(3),
	projection: new Float64Array(new SharedArrayBuffer(Projection.Size * Float64Array.BYTES_PER_ELEMENT)),
	ranges: new Float64Array(0),
	rows: integers(0),
	chosen: integers(0),
	counts: integers(0),
	offsets: new Uint32Array(0),
	attributeOffsets: integers(0),
	totals: new Uint32Array(0),
	targets: integers(0),
	streams: [floats(0), floats(0)]
});

/**
 * Coordinates selection, the exclusive prefix sum and packing. Each view retains
 * two independent outputs so moving meshes cannot evict stationary instances.
 * A fixed view can reuse either output until its source revisions change.
 */
export class InstanceExtraction implements ResourcePartitions<InstancePartition> {
	readonly #jobs: InstancePartition[] = [];
	readonly #views: CameraView[] = [];
	#work?: InstanceWork;
	#pending = false;
	#compact = false;
	#sparseFrames = 0;
	#layoutRevision = -1;

	/** The scheduler sees zero jobs for empty, cached or locally executed work. */
	public get length(): number {
		const count = this.#work?.parts[0] ?? 0;
		return count > 1 ? count : 0;
	}

	/** Expose completed layers in the same camera order used for visibility. */
	public get layers(): readonly InstanceLayer[] | undefined {
		return this.#compact ? this.#work!.layers : undefined;
	}

	public at(index: number): InstancePartition | undefined {
		if (index >= 0 && index < this.length) {
			return this.#job(index);
		}
	}

	/** Avoid retaining disabled cameras and reusing a previous frame's dispatch. */
	public reset(): void {
		this.#sparseFrames = 0;
		this.#clearWork();
	}

	/** Capture page ranges on main after visibility and before any worker reads them. */
	public prepare(
		source: MeshPages,
		meshes: MeshRows,
		views: readonly CameraView[],
		workers: number,
		visibility?: FrustumQueryBatch3
	): void {
		if (workers < 2 || !this.#enoughWork(source, views, workers)) {
			this.reset();
			return;
		}
		if (this.#preferIncremental(source, views)) {
			this.#clearWork();
			return;
		}
		this.#compact = true;

		if (!this.#work) {
			this.#work = { parts: integers(1), selections: source.selections, layouts: source.layouts, layers: [] };
		}
		const work = this.#work;
		const { layers } = work;
		if (
			this.#layoutRevision !== source.layoutRevision ||
			work.selections !== source.selections ||
			layers.length !== views.length * 2
		) {
			this.#layoutRevision = source.layoutRevision;
			work.layouts = source.layouts;
			work.selections = source.selections;
			layers.length = views.length * 2;
			this.#pending = true;
		}

		// Record the inverse mapping while the workers still own their packed slots.
		const capture = this.#sparseFrames === SPARSE_FRAMES - 1 &&
			(source.moving.changed || source.fixed.changed);
		let candidates = 0;
		let maxPages = 0;
		let changed = false;
		for (let i = 0; i < views.length; i++) {
			const view = views[i];
			const sameView = this.#views[i] === view;
			const refresh = view.changed || !sameView;
			this.#views[i] = view;
			for (let k = 0; k < 2; k++) {
				const group = k === 0 ? source.fixed : source.moving;
				const layer = (layers[i * 2 + k] ??= createLayer());
				layer.state[State.Capture] = Number(capture);
				// Moving instances may now live only in the upload range after the fixed prefix.
				layer.state[State.Changed] = Number(refresh || group.changed || source.fixed.changed);
				if (!layer.state[State.Changed]) {
					continue;
				}

				changed = true;
				const bins = source.models.length;
				if (layer.totals.length !== bins * Stat.Size) {
					layer.totals = new Uint32Array(bins * Stat.Size);
					layer.offsets = integers(bins);
					layer.attributeOffsets = integers(bins);
					layer.targets = integers(bins);
					layer.counts = integers(workers * bins * Stat.Size);
					this.#pending = true;
				}
				if (!sameView) {
					layer.state[State.Pages] = 0;
				}
				candidates += this.#prepareLayer(layer, group, view, source.projected, visibility?.result(i));
				maxPages = Math.max(maxPages, layer.state[State.Pages]);
			}
		}
		this.#views.length = views.length;
		if (!changed) {
			work.parts[0] = 0;
			return;
		}

		const parts = Math.min(workers, maxPages, Math.ceil(candidates / ROWS_PER_JOB));
		work.parts[0] = candidates >= MIN_CANDIDATES ? parts : 1;
		if (work.parts[0] === 1) {
			const job = this.#job(0);
			job.count(meshes);
			this.#prefix();
			job.pack(meshes, source.clips, source.now);
		}
	}

	/** Assign non-overlapping model slices and grow staging only for visible instances. */
	public prefix(): void {
		if (this.length) {
			this.#prefix();
		}
	}

	/** Publish replacement columns only. Ordinary frame data stays in shared memory. */
	public drainChanges(): InstanceWork | undefined {
		if (this.#pending) {
			this.#pending = false;
			return this.#work;
		}
	}

	public applyChanges(work: InstanceWork): void {
		this.#work = work;
		this.#jobs.length = 0;
	}

	#clearWork(): void {
		this.#views.length = 0;
		this.#compact = false;
		if (this.#work && this.#work.layers.length) {
			this.#work.parts[0] = 0;
			this.#work.layers.length = 0;
			this.#work.selections = [];
			this.#pending = true;
		}
	}

	/**
	 * Full-page traversal alone pays for dispatch at large sizes. Near the
	 * crossover, a narrow camera can see very few of the meshes it tests.
	 * Use the last draw counts as a cost estimate only. A change of policy
	 * always rebuilds visibility using the current camera and page revisions.
	 */
	#enoughWork(source: MeshPages, views: readonly CameraView[], workers: number): boolean {
		const pairs = source.count * views.length;
		const detailed = source.lod || source.detailedCount * 2 >= source.count;
		const threshold = detailed
			? (this.#compact ? EXIT_COMPACT : ENTER_COMPACT)
			: (this.#compact ? EXIT_TRANSLATION : ENTER_TRANSLATION);
		if (pairs < threshold || (!detailed && workers < 4)) {
			return false;
		}

		// Translation-only pages can update a single position stream in place.
		// With fewer workers they need a denser view to justify both passes.
		const dense = !detailed && workers < 6;
		if (!dense && pairs >= threshold * (detailed ? 3 : 4)) {
			return true;
		}

		// An idle scene that was packed incrementally needs no second upload.
		let changed = this.#compact || source.moving.changed || source.fixed.changed;
		let remaining = dense
			? pairs * (this.#compact ? 0.25 : 0.5)
			: (this.#compact ? ROWS_PER_JOB : MIN_CANDIDATES);
		for (const view of views) {
			changed ||= view.changed;
			for (const batch of view.batches) {
				remaining -= batch.count;
				if (remaining <= 0) {
					break;
				}
			}
			if (changed && remaining <= 0) {
				return true;
			}
		}
		return false;
	}

	/** Compare touched rows with the layers compact packing would actually rebuild. */
	#preferIncremental(source: MeshPages, views: readonly CameraView[]): boolean {
		const { fixed, moving, dirtyCount } = source;
		const rebuild = (fixed.changed ? fixed.count : 0) + (moving.changed ? moving.count : 0);
		for (const view of views) {
			if (view.changed) {
				this.#sparseFrames = 0;
				return false;
			}
		}

		if (dirtyCount > rebuild * EXIT_INCREMENTAL) {
			this.#sparseFrames = 0;
		} else if (rebuild && this.#sparseFrames < SPARSE_FRAMES) {
			this.#sparseFrames = dirtyCount <= rebuild * ENTER_INCREMENTAL ? this.#sparseFrames + 1 : 0;
		}

		return this.#sparseFrames === SPARSE_FRAMES;
	}

	#prefix(): void {
		const { parts, layers, layouts } = this.#work!;
		for (let index = 0; index < layers.length; index++) {
			const layer = layers[index];
			if (!layer.state[State.Changed]) {
				continue;
			}

			const { totals, counts, offsets, attributeOffsets, targets, streams } = layer;
			const fixed = index % 2 ? layers[index - 1] : undefined;
			const scene = this.#views[index >>> 1].scene;
			let visible = 0;
			let staged = 0;
			let stagedAttributes = 0;
			let used = 2;
			totals.fill(0);
			for (let i = 0; i < totals.length; i += Stat.Size) {
				const model = i / Stat.Size;
				for (let part = 0; part < parts[0]; part++) {
					const base = part * totals.length + i;
					const cursor = totals[i];
					for (let j = 0; j < Stat.Size; j++) {
						totals[i + j] += counts[base + j];
					}
					counts[base] = cursor;
				}

				visible += totals[i];
				// Keep fixed data available to restore a prefix when the moving suffix grows.
				// Worker cursors are model-relative, so a change of destination is one offset.
				const prefix = fixed?.totals[i] ?? 0;
				const layout = layouts[model];
				const batch = fixed && totals[i] && scene.packingTarget(model, prefix + totals[i], layout);
				if (batch) {
					const target = this.#bind(streams, used, batch);
					used = Math.max(used, target + 2);
					targets[model] = target;
					offsets[model] =
						batch.positions.data.byteOffset / (INSTANCE_POSITION_FLOATS * FLOAT32_BYTES) + prefix;
					attributeOffsets[model] = offsets[model] * layout.stride;
				} else {
					targets[model] = 0;
					offsets[model] = staged;
					staged += totals[i];
					attributeOffsets[model] = stagedAttributes;
					stagedAttributes += totals[i] * layout.stride;
				}
			}

			if (layer.state[State.Capture]) {
				// Each model owns a disjoint run in exactly the same order as its upload.
				let offset = offsets.length;
				const size = offset + visible * 2;
				if (!layer.owners || layer.owners.length < size) {
					layer.owners = integers(size);
					this.#pending = true;
				}
				for (let model = 0; model < offsets.length; model++) {
					layer.owners[model] = offset;
					offset += totals[model * Stat.Size] * 2;
				}
			}

			if (streams.length > used) {
				streams.length = used;
				this.#pending = true;
			}
			this.#reserveStaging(streams, 0, staged * INSTANCE_POSITION_FLOATS, !!fixed);
			this.#reserveStaging(streams, 1, stagedAttributes, !!fixed);
		}
	}

	/**
	 * Moving rows normally pack directly into the upload slabs after their first draw.
	 * Release oversized temporary columns once the slab takes over. Keep a little
	 * scratch for small, frequently growing batches and preserve cached static rows.
	 */
	#reserveStaging(streams: Float32Array[], index: number, length: number, moving: boolean): void {
		const previous = streams[index].length;
		if (length > previous || (moving && previous > RETAINED_SCRATCH_FLOATS && length < previous / 8)) {
			streams[index] = floats(length ? capacity(length) : 0);
			this.#pending = true;
		}
	}

	/** Publish one pair of views per slab, even when thousands of models share it. */
	#bind(streams: Float32Array[], used: number, batch: ModelBatch): number {
		const positions = batch.positions.data.buffer;
		const attributes = batch.attributes.data;
		for (let i = 2; i <= used; i += 2) {
			if (
				streams[i]?.buffer === positions &&
				(attributes.length ? streams[i + 1].buffer === attributes.buffer : !streams[i + 1].length)
			) {
				return i;
			}
		}

		streams[used] = new Float32Array(positions);
		streams[used + 1] = attributes.length ? new Float32Array(attributes.buffer) : attributes;
		this.#pending = true;
		return used;
	}

	#job(index: number): InstancePartition {
		return this.#jobs[index] ??= new InstancePartition(this.#work!, index);
	}

	#prepareLayer(
		layer: InstanceLayer,
		group: MeshPages['fixed'],
		view: CameraView,
		projected: boolean,
		hits?: FrustumPages3
	): number {
		const { pages } = group;
		if (layer.ranges.length < pages.length * Range.Size) {
			// Preserve the full ECS revision even in worlds with more than 2^32 stages.
			const length = capacity(pages.length) * Range.Size;
			layer.ranges = new Float64Array(new SharedArrayBuffer(length * Float64Array.BYTES_PER_ELEMENT));
			layer.state[State.Pages] = 0;
			this.#pending = true;
		}
		if (hits && pages.length && layer.rows.length < hits.rowCount) {
			layer.rows = integers(capacity(hits.rowCount));
			layer.state[State.Pages] = 0;
			this.#pending = true;
		}
		const { state, planes, eye, projection, ranges, rows, chosen } = layer;
		state[State.Layers] = view.layers;
		planes.set(view.planes);
		for (let axis = 0; axis < 3; axis++) {
			eye[axis] = view.view[ViewUniformOffset.Eye + axis];
		}
		if (projected) {
			const { view: camera, perspective, pixelsPerUnit } = view.lodProjection;
			projection[Projection.X] = -camera[2];
			projection[Projection.Y] = -camera[6];
			projection[Projection.Z] = -camera[10];
			projection[Projection.Offset] = -camera[14];
			projection[Projection.Pixels] = pixelsPerUnit;
			projection[Projection.Perspective] = Number(perspective);
		}

		let used = 0;
		let cursor = 0;
		let partial = 0;
		for (let index = 0; index < pages.length; index++) {
			const page = pages[index];
			const match = hits?.findPage(page.tableId, page.pageId, page.count, page.revisions[0], page.maxRadius);
			if (match === -1) {
				continue;
			}

			const p = used++ * Range.Size;
			// Reuse the previous frame's choices only while candidate slots still
			// refer to the same ECS rows. A partial frustum result can reorder them.
			const sparse = hits && match !== undefined && !hits.wholePages[match];
			const start = cursor;
			const keep = projected && used <= state[State.Pages] &&
				!(page.dirty & (Change.Asset | Change.Membership)) &&
				ranges[p + Range.Model] === 0 &&
				ranges[p + Range.Table] === page.tableId && ranges[p + Range.Page] === page.pageId &&
				ranges[p + Range.Start] === start && ranges[p + Range.RowStart] === (sparse ? partial : -1);
			const oldEnd = ranges[p + Range.End];
			ranges[p + Range.Source] = index;
			ranges[p + Range.Table] = page.tableId;
			ranges[p + Range.Page] = page.pageId;
			ranges[p + Range.Membership] = page.revisions[0];
			ranges[p + Range.Asset] = page.uniformAsset;
			ranges[p + Range.Radius] = page.maxRadius;
			ranges[p + Range.Receiver] = Number(!!page.receives);
			ranges[p + Range.Start] = cursor;
			if (sparse) {
				ranges[p + Range.RowStart] = partial;
				cursor += hits.offsets[match + 1] - hits.offsets[match];
				for (let i = hits.offsets[match]; i < hits.offsets[match + 1]; i++) {
					if (keep && rows[partial] !== hits.rows[i]) {
						chosen[start + i - hits.offsets[match]] = 0;
					}
					rows[partial++] = hits.rows[i];
				}
			} else {
				// Direct tests include uncovered pages and meshes larger than the previous padding.
				ranges[p + Range.RowStart] = -1;
				cursor += page.count;
			}
			if (projected && (!keep || cursor > oldEnd)) {
				chosen.fill(0, keep ? oldEnd : start, cursor);
			}
			ranges[p + Range.End] = cursor;
		}
		// Zero marks a rejected row. Model indices are dense regardless of the asset IDs.
		const models = layer.totals.length / Stat.Size;
		const bytes = models <= UINT8_MAX
			? Uint8Array.BYTES_PER_ELEMENT
			: models <= UINT16_MAX ? Uint16Array.BYTES_PER_ELEMENT : Uint32Array.BYTES_PER_ELEMENT;
		if (cursor && (cursor > layer.chosen.length || layer.chosen.BYTES_PER_ELEMENT < bytes)) {
			const buffer = new SharedArrayBuffer(capacity(cursor) * bytes);
			layer.chosen = bytes === Uint8Array.BYTES_PER_ELEMENT
				? new Uint8Array(buffer)
				: bytes === Uint16Array.BYTES_PER_ELEMENT ? new Uint16Array(buffer) : new Uint32Array(buffer);
			this.#pending = true;
		}
		state[State.Pages] = used;
		return cursor;
	}
}
