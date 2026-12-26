import {
	classifyFrustumBounds,
	filterFrustumSpheres,
	type FrustumPages3
} from '@dark-star/spatial';

import { packAnimation } from '../animation/pack-animation';
import {
	createBatch,
	INSTANCE_POSITION_FLOATS,
	instanceVariant,
	markInstanceRange,
	type ModelBatch
} from '../graphics/frame';
import type { InstanceLayout } from '../graphics/instance-layout';
import { ALL_PLANES, OUTSIDE_FRUSTUM } from '../matrix';
import type { ModelAsset } from '../model';
import { mirrored, ZERO_SCALE_FALLBACK } from './instance-attributes';
import { Range, Stat, State, type InstanceLayer } from './instance-partition';
import { LocalExtraction, preferLocalPacking } from './local-extraction';
import { ALL_ATTRIBUTES, Change, type MeshPages, type MeshPage } from './mesh-pages';
import { meshInFrustum } from './mesh-visibility';
import { pageLod, projectedModel } from './page-visibility';

type ScenePage = Pick<MeshPage, 'position' | 'scale' | 'rotation' | 'tint' | 'layers'> & {
	readonly mesh: MeshPage;
	readonly hasAttributes: boolean;
	readonly slots: Int32Array;
	readonly occupied: Uint32Array;
	readonly batches: (SceneBatch | undefined)[];
	lods?: (ReadyLod | undefined)[];
	repack?: boolean;
	planeMask: number;
	count: number;
};

const ALL_TRANSFORMS = Change.Position | ALL_ATTRIBUTES;
const ALL_TRANSFORM_CHANGES = Change.Membership | Change.Asset | ALL_TRANSFORMS | Change.Layers;
const NO_SLOT = -1;
const DEPTH_TRANSFORMS = Change.Position | Change.Rotation | Change.Scale;

interface SceneBatch extends ModelBatch {
	dirtyAt: number;
	readonly pages: ScenePage[];
	rows: Uint32Array;
}

interface ReadyLod {
	readonly base: SceneBatch;
	readonly bounds: ModelBatch['bounds'];
	readonly alternatives: readonly { model: SceneBatch; threshold: number }[];
	readonly projected: boolean;
	readonly radius: number;
}

export interface LodProjection {
	readonly view: Float32Array;
	pixelsPerUnit: number;
	perspective: boolean;
}

interface SceneView {
	readonly candidates?: FrustumPages3;
	readonly planes: Float32Array;
	readonly layers: number;
	readonly eye?: Float32Array;
	readonly projection?: LodProjection;
	readonly changed: boolean;
	readonly layersChanged: boolean;
}

/** Owns packed render instances and tracks their source pages across frames. */
export class SceneBatches {
	public readonly active: ModelBatch[] = [];
	public readonly dirty: ModelBatch[] = [];
	public readonly blended = new Set<ModelBatch>();

	readonly #pages = new Map<MeshPage, ScenePage>();
	readonly #byModel = new Map<ModelAsset, SceneBatch>();
	readonly #readyLods = new Map<number, ReadyLod>();
	readonly #local?: LocalExtraction;
	#removed = new Uint32Array(0);
	#rows = new Uint32Array(0);
	#batchRevision = 0;
	#uploadRevision = 0;
	#transparentRevision = 0;
	#batchesChanged = false;
	#viewLayers = -1;
	#compact = false;
	#selections?: MeshPages['selections'];
	#layoutRevision = -1;

	public constructor(private readonly source: MeshPages, local = false) {
		if (local) {
			this.#local = new LocalExtraction((index) => this.#modelBatch(index));
		}
	}

	/** Pages that outgrow this cached radius fall back to direct tests for one frame. */
	public get padding(): number {
		return this.source.padding;
	}

	/** Revision of draw batches, independent of changes to their transforms. */
	public get batchRevision(): number {
		return this.#batchRevision;
	}

	/** Changes when a blended primitive enters, leaves, or changes depth. */
	public get transparentRevision(): number {
		return this.#transparentRevision;
	}

	/** Keeps pending changes until the active backend has accepted their uploads. */
	public finishUploads(): void {
		if (this.dirty.length !== 0) {
			for (const { positions, attributes } of this.dirty) {
				positions.start = attributes.start = Infinity;
				positions.end = attributes.end = 0;
			}
			this.dirty.length = 0;
			this.#uploadRevision++;
		}
	}

	/** Counts instances on pages that intersect the camera, including models still loading. */
	public estimateVisibleInstances(): number {
		let count = 0;

		if (this.#compact) {
			for (const batch of this.active) {
				count += batch.count;
			}
			return count;
		}

		for (const page of this.#pages.values()) {
			if (page.planeMask !== OUTSIDE_FRUSTUM) {
				count += page.count;
			}
		}

		return count;
	}

	/** Updates page visibility and the affected instance ranges. */
	public update(
		planes: Float32Array,
		layers: number,
		viewChanged: boolean,
		eye?: Float32Array,
		projection?: LodProjection,
		candidates?: FrustumPages3
	): boolean {
		const source = this.source;
		if (this.#local) {
			const refresh = viewChanged || layers !== this.#viewLayers;
			if (this.#compact && !refresh && !source.fixed.changed && !source.moving.changed) {
				return false;
			}

			if (candidates && preferLocalPacking(source, candidates, refresh, this.#compact)) {
				const rebuildFixed = refresh || !this.#compact || source.fixed.changed;
				this.#local.pack(source, rebuildFixed, planes, layers, eye, candidates);
				this.#publish(this.#local.fixed, this.#local.moving, rebuildFixed);
				this.#viewLayers = layers;

				return true;
			}
		}

		if (this.#compact) {
			this.#beginIncremental();
		}
		const layersChanged = layers !== this.#viewLayers;
		const view: SceneView = {
			planes,
			layers,
			eye,
			projection,
			candidates,
			changed: viewChanged,
			layersChanged
		};
		let changed = viewChanged || layersChanged;
		this.#refreshSelections();

		let tracked = 0;
		for (const mesh of source.pages.values()) {
			let entry = this.#pages.get(mesh);
			let dirty = mesh.dirty;
			if (entry?.repack) {
				entry.repack = false;
				dirty |= Change.Asset;
			}
			if (!entry) {
				// An omitted page had no visible slots in the last compact frame.
				if (!dirty && !viewChanged && !layersChanged) {
					continue;
				}

				entry = this.#createPage(mesh);
				dirty |= Change.Membership;
			}
			tracked++;
			if (dirty || viewChanged || layersChanged) {
				this.#updatePage(entry, mesh.count, dirty, view);
				changed = true;
			}
		}

		if (this.#pages.size !== tracked) {
			for (const [mesh, entry] of this.#pages) {
				if (mesh.seen !== source.scan) {
					this.#removePage(entry);
					this.#pages.delete(mesh);
					changed = true;
				}
			}
		}
		this.#viewLayers = layers;

		if (this.#batchesChanged) {
			this.#batchRevision++;
			this.#batchesChanged = false;
		}

		return changed;
	}

	/** Reuse only live, aligned upload ranges. Growing batches take the staging path. */
	public packingTarget(model: number, count: number, layout: InstanceLayout): ModelBatch | undefined {
		const batch = this.#byModel.get(this.source.models[model]);
		if (
			!batch || batch.layout !== layout ||
			batch.positions.data.length < count * INSTANCE_POSITION_FLOATS ||
			!(batch.positions.data.buffer instanceof SharedArrayBuffer)
		) {
			return;
		}

		const data = batch.attributes.data;
		if (
			layout.stride &&
			(data.length < count * layout.stride ||
				!(data.buffer instanceof SharedArrayBuffer) ||
				data.byteOffset * INSTANCE_POSITION_FLOATS !==
					batch.positions.data.byteOffset * layout.stride)
		) {
			return;
		}

		return batch;
	}

	/** Publish a stationary prefix and a moving suffix in each existing GPU allocation. */
	public publish(fixed: InstanceLayer, moving: InstanceLayer): void {
		const stationaryChanged = fixed.state[State.Changed] !== 0;
		const movingChanged = moving.state[State.Changed] !== 0;
		if (!stationaryChanged && !movingChanged) {
			return;
		}

		this.#publish(fixed.totals, moving.totals, stationaryChanged, fixed, moving);
		if (moving.state[State.Capture]) {
			this.#beginIncremental(fixed, moving);
		}
	}

	/** Forgets GPU state as soon as the owning asset is unloaded. */
	public release(model: ModelAsset): ModelBatch | undefined {
		const batch = this.#byModel.get(model);
		this.#byModel.delete(model);

		return batch;
	}

	public clear(): void {
		this.#pages.clear();
		this.#byModel.clear();
		this.#readyLods.clear();
		this.#selections = undefined;
		this.#compact = false;
		this.#viewLayers = -1;
		this.active.length = 0;
		this.finishUploads();
		this.blended.clear();
	}

	/** Both packers publish identical model counts. Only workers need staging copies. */
	#publish(
		fixedCounts: Uint32Array,
		movingCounts: Uint32Array,
		stationaryChanged: boolean,
		fixed?: InstanceLayer,
		moving?: InstanceLayer
	): void {
		if (!this.#compact) {
			this.#pages.clear();
			for (const batch of this.#byModel.values()) {
				batch.pages.length = 0;
			}
			this.#compact = true;
		}

		const models = this.source.models;
		const oldCount = this.active.length;
		const hadBlended = this.blended.size > 0;
		for (const previous of this.active) {
			previous.activeIndex = NO_SLOT;
		}
		this.blended.clear();
		let active = 0;
		let changed = false;
		for (let i = 0; i < models.length; i++) {
			const k = i * Stat.Size;
			const prefix = fixedCounts[k];
			const suffix = movingCounts[k];
			const count = prefix + suffix;
			if (!count) {
				continue;
			}

			const batch = this.#modelBatch(i + 1);
			const variant = instanceVariant(batch);
			const layout = this.source.layouts[i];
			const layoutChanged = batch.layout !== layout;
			const { stride } = layout;
			batch.layout = layout;
			changed ||= layoutChanged || this.active[active] !== batch || batch.count !== count;
			this.active[active] = batch;
			batch.activeIndex = active++;
			batch.count = count;
			batch.attributeCount = fixedCounts[k + Stat.Attributes] + movingCounts[k + Stat.Attributes];
			batch.tintedCount = fixedCounts[k + Stat.Tinted] + movingCounts[k + Stat.Tinted];
			batch.mirroredCount = fixedCounts[k + Stat.Mirrored] + movingCounts[k + Stat.Mirrored];
			changed ||= variant !== instanceVariant(batch);
			if (batch.transparentPrimitives) {
				this.blended.add(batch);
			}

			const { positions, attributes } = batch;
			const grow = positions.data.length < count * INSTANCE_POSITION_FLOATS;
			const capacity = grow ? 2 ** Math.ceil(Math.log2(count)) : positions.data.length / INSTANCE_POSITION_FLOATS;
			if (grow) {
				positions.data = new Float32Array(capacity * INSTANCE_POSITION_FLOATS);
			}
			const resize = layoutChanged || attributes.data.length < count * stride;
			if (resize && moving) {
				attributes.data = new Float32Array(capacity * stride);
			}

			// A changed prefix can move the suffix even when its own input was cached.
			const start = stationaryChanged || grow || resize ? 0 : prefix;
			if (fixed && start === 0 && prefix) {
				this.#copy(batch, fixed, i, 0, prefix);
			}
			if (moving && suffix && !moving.targets[i]) {
				this.#copy(batch, moving, i, prefix, suffix);
			}
			if (start < count) {
				markInstanceRange(positions, start * INSTANCE_POSITION_FLOATS, count * INSTANCE_POSITION_FLOATS);
				if (attributes.data.length) {
					markInstanceRange(attributes, start * stride, count * stride);
				}
				this.#markDirty(batch);
			}
		}

		// Pending uploads may still reference a batch that just became invisible.
		for (const batch of this.dirty) {
			if (batch.activeIndex === NO_SLOT) {
				batch.count = 0;
			}
		}
		this.active.length = active;
		if (changed || oldCount !== active) {
			this.#batchRevision++;
		}
		if (hadBlended || this.blended.size) {
			this.#transparentRevision++;
		}
	}

	#createPage(mesh: MeshPage): ScenePage {
		const entry = {
			mesh,
			position: mesh.position,
			rotation: mesh.rotation,
			scale: mesh.scale,
			tint: mesh.tint,
			layers: mesh.layers,
			hasAttributes: !!(mesh.rotation || mesh.scale || mesh.tint),
			slots: new Int32Array(mesh.capacity).fill(NO_SLOT),
			occupied: new Uint32Array(Math.ceil(mesh.capacity / 32)),
			batches: [],
			planeMask: OUTSIDE_FRUSTUM,
			count: 0
		};
		this.#pages.set(mesh, entry);

		return entry;
	}

	/**
	 * Keep model identities, pending uploads and arena views across layout changes.
	 * An abrupt cutoff (e.g. losing a camera) has no capture, so the first update
	 * repopulates the existing buffers from the current view instead.
	 */
	#beginIncremental(fixed?: InstanceLayer, moving?: InstanceLayer): void {
		this.#compact = false;
		for (const batch of this.#byModel.values()) {
			if (!moving || batch.activeIndex === NO_SLOT) {
				batch.activeIndex = NO_SLOT;
				batch.count = batch.attributeCount = batch.mirroredCount = batch.tintedCount = 0;
			}
			batch.pages.length = batch.count;
			const capacity = batch.positions.data.length / INSTANCE_POSITION_FLOATS;
			if (batch.rows.length < capacity) {
				batch.rows = new Uint32Array(capacity);
			}
		}

		if (!fixed || !moving) {
			this.#viewLayers = -1;
			this.active.length = 0;
			this.blended.clear();
			this.#batchRevision++;
			this.#transparentRevision++;
			return;
		}

		this.#refreshSelections();
		this.#viewLayers = moving.state[State.Layers];
		if (fixed.state[State.Changed]) {
			this.#adopt(fixed, this.source.fixed.pages);
		} else {
			this.#adoptCachedPrefix(fixed);
		}
		this.#adopt(moving, this.source.moving.pages, fixed);
	}

	#refreshSelections(): void {
		// Invalidate only the models whose set of source columns changed. Existing
		// slots must be removed with the old stride before the new rows are inserted.
		if (this.#layoutRevision !== this.source.layoutRevision || this.#selections !== this.source.selections) {
			this.#layoutRevision = this.source.layoutRevision;
			for (let i = 0; i < this.source.models.length; i++) {
				const batch = this.#byModel.get(this.source.models[i]);
				const layout = this.source.layouts[i];
				if (!batch || batch.layout === layout) {
					continue;
				}
				while (batch.count) {
					const last = batch.count - 1;
					batch.pages[last].repack = true;
					this.#remove(batch, batch.pages[last], batch.rows[last]);
				}
				batch.layout = layout;
				batch.attributes.data = new Float32Array(0);
			}
		}
		if (this.#selections !== this.source.selections) {
			this.#selections = this.source.selections;
			this.#readyLods.clear();
		}
	}

	/**
	 * Cached stationary rows already have a stable order within each model. Replay
	 * their saved choices without culling, packing or uploading the prefix again.
	 */
	#adoptCachedPrefix(layer: InstanceLayer): void {
		const { state, chosen, counts, ranges, rows } = layer;
		counts.fill(0, 0, layer.totals.length);
		for (let p = 0; p < state[State.Pages] * Range.Size; p += Range.Size) {
			const mesh = this.source.fixed.pages[ranges[p + Range.Source]];
			const start = ranges[p + Range.Start];
			const end = ranges[p + Range.End];
			const common = ranges[p + Range.Model];
			if (common < 0) {
				continue;
			}
			let page: ScenePage | undefined;
			for (let i = start; i < end; i++) {
				const model = common || chosen[i];
				if (model) {
					page ??= this.#adoptPage(mesh);
					const rowStart = ranges[p + Range.RowStart];
					const row = rowStart < 0 ? i - start : rows[rowStart + i - start];
					const slot = counts[(model - 1) * Stat.Size]++;
					this.#connect(page, row, this.#modelBatch(model), slot);
				}
			}
		}
	}

	/** Reconnect visible slots in both directions without touching their packed transforms. */
	#adopt(layer: InstanceLayer, pages: MeshPage[], fixed?: InstanceLayer): void {
		const owners = layer.owners!;
		for (let model = 0; model < this.source.models.length; model++) {
			const count = layer.totals[model * Stat.Size];
			if (!count) {
				continue;
			}

			const batch = this.#modelBatch(model + 1);
			const start = fixed?.totals[model * Stat.Size] ?? 0;
			let cursor = owners[model];
			let page: ScenePage | undefined;
			for (let slot = start; slot < start + count; slot++) {
				const mesh = pages[owners[cursor++]];
				if (page?.mesh !== mesh) {
					page = this.#adoptPage(mesh);
				}
				this.#connect(page, owners[cursor++], batch, slot);
			}
		}
	}

	#adoptPage(mesh: MeshPage): ScenePage {
		let page = this.#pages.get(mesh);
		if (!page) {
			page = this.#createPage(mesh);
			page.planeMask = ALL_PLANES;
			page.count = mesh.count;
			page.batches.length = mesh.count;
		}
		return page;
	}

	#connect(page: ScenePage, row: number, batch: SceneBatch, slot: number): void {
		page.slots[row] = slot;
		page.batches[row] = batch;
		page.occupied[row >>> 5] |= 1 << (row & 31);
		batch.pages[slot] = page;
		batch.rows[slot] = row;

		if (this.source.lod) {
			const id = page.mesh.ids[row];
			if (this.source.selections[id].alternatives.length) {
				(page.lods ??= [])[row] = this.#resolveLod(id);
			}
		}
	}

	#copy(batch: SceneBatch, layer: InstanceLayer, model: number, to: number, count: number): void {
		const p = INSTANCE_POSITION_FLOATS;
		const from = layer.offsets[model] * p;
		const [positions, attributes] = layer.streams;
		batch.positions.data.set(positions.subarray(from, from + count * p), to * p);
		const { stride } = batch.layout;
		if (stride) {
			const start = layer.attributeOffsets[model];
			batch.attributes.data.set(attributes.subarray(start, start + count * stride), to * stride);
		}
	}

	#updatePage(entry: ScenePage, count: number, dirty: number, view: SceneView): void {
		if (dirty & Change.Membership) {
			// ECS compaction can replace the entity assigned to any row of this page.
			this.#removePage(entry);
			entry.batches.length = count;
			entry.count = count;
			dirty = ALL_TRANSFORM_CHANGES;
		}

		if (dirty & Change.Asset) {
			entry.lods = undefined;
		}

		const previous = entry.planeMask;
		const lodChanged =
			entry.lods !== undefined &&
			(view.changed || !!(dirty & (Change.Asset | Change.Position | Change.Scale)));

		// A moving boundary page can use the index or test the six planes
		// directly, avoiding a second scan just to recompute its box.
		if (view.candidates && entry.mesh.boundsDirty && previous > 0) {
			entry.planeMask = ALL_PLANES;
			this.#updateBoundary(entry, view, dirty, lodChanged);
			return;
		}

		const packedPositions =
			previous === 0 &&
			dirty === Change.Position &&
			!view.changed &&
			!view.layersChanged &&
			entry.lods === undefined;

		if (entry.mesh.boundsDirty) {
			this.#updateBounds(entry, packedPositions);
		} else if (packedPositions) {
			this.#updatePositions(entry);
		}

		const planeMask = classifyFrustumBounds(view.planes, entry.mesh.bounds);
		entry.planeMask = planeMask;

		if (packedPositions && planeMask === 0) {
			return;
		}

		if (planeMask === OUTSIDE_FRUSTUM) {
			if (previous !== OUTSIDE_FRUSTUM) {
				this.#removePage(entry);
			}

			return;
		}

		const cullingChanged = view.changed || !!(dirty & DEPTH_TRANSFORMS);
		const visibilityStable = !view.layersChanged && !(dirty & (Change.Asset | Change.Layers));

		const stable =
			visibilityStable && previous === planeMask && (planeMask === 0 || !cullingChanged);

		if (planeMask !== 0 && !stable) {
			this.#updateBoundary(entry, view, dirty, lodChanged);
			return;
		}

		if (stable && !lodChanged) {
			if (dirty === Change.Position) {
				this.#updatePositions(entry);

				return;
			}

			if (!(dirty & ALL_ATTRIBUTES)) {
				return;
			}
		}

		this.#updateRows(entry, dirty, view, planeMask, stable, lodChanged, 0, count);
	}

	/** Resolve boundary rows in page order, using the prepared result only for covered pages. */
	#updateBoundary(entry: ScenePage, view: SceneView, dirty: number, lodChanged: boolean): void {
		const hits = view.candidates;
		if (hits) {
			const match = hits.findPage(
				entry.mesh.tableId,
				entry.mesh.pageId,
				entry.count,
				entry.mesh.revisions[0],
				entry.mesh.maxRadius
			);
			if (match === -1) {
				this.#removePage(entry);
				entry.planeMask = OUTSIDE_FRUSTUM;
				return;
			}
			if (match !== undefined && !hits.wholePages[match]) {
				const start = hits.offsets[match];
				const end = hits.offsets[match + 1];
				this.#removeMissing(entry, hits.rows, start, end);
				this.#updateRows(
					entry, dirty, view, entry.planeMask, false, lodChanged, start, end, hits.rows
				);
				return;
			}
		}

		if (this.#rows.length < entry.count) {
			this.#rows = new Uint32Array(entry.slots.length);
		}
		const end = filterFrustumSpheres(
			view.planes, entry.planeMask, entry.position, entry.mesh.maxRadius, entry.count, this.#rows
		);
		this.#removeMissing(entry, this.#rows, 0, end);
		// Even equal-radius rows can have different orientations or model origins.
		this.#updateRows(entry, dirty, view, entry.planeMask, false, lodChanged, 0, end, this.#rows);
	}

	#updateRows(
		entry: ScenePage,
		dirty: number,
		view: SceneView,
		planeMask: number,
		stable: boolean,
		lodChanged: boolean,
		start: number,
		end: number,
		order?: Uint32Array
	): void {
		const { x, y, z } = entry.position;
		const masks = entry.layers;
		const eye = view.eye;
		const { uniformAsset, bounds, boundsDirty } = entry.mesh;
		const common = uniformAsset >= 0 ? this.source.selections[uniformAsset] : undefined;
		const level = common?.alternatives.length && !boundsDirty ? pageLod(bounds, eye, common) : -1;
		let commonBatch: SceneBatch | undefined;
		let commonLod: ReadyLod | undefined;

		for (let index = start; index < end; index++) {
			const row = order ? order[index] : index;
			let slot = entry.slots[row];
			if (stable && slot === NO_SLOT) {
				continue;
			}

			let batch = entry.batches[row];
			let lod = entry.lods?.[row];
			let changes = dirty;
			const resolve = slot === NO_SLOT || !!(dirty & Change.Asset);
			const id = resolve ? (uniformAsset >= 0 ? uniformAsset : entry.mesh.ids[row]) : 0;
			const selection = resolve ? (common ?? this.source.selections[id]) : undefined;
			const volume = resolve ? selection : lod ?? batch;
			const visible = stable || (
				volume &&
				(!masks || (masks[row] & view.layers) !== 0) &&
				(planeMask === 0 || meshInFrustum(
					view.planes,
					planeMask,
					x[row],
					y[row],
					z[row],
					volume.radius * this.#scaleRadius(entry.scale, row),
					volume.bounds,
					entry.rotation,
					entry.scale,
					row
				))
			);

			if (!visible) {
				if (batch) {
					this.#remove(batch, entry, row);
				}

				continue;
			}

			// A hidden row has no model or LOD references. Resolve the current asset
			// only when it passes both the camera mask and the mesh bounds test.
			if (selection) {
				lod = selection.alternatives.length ? (commonLod ?? this.#resolveLod(id)) : undefined;
				const base = commonBatch ?? lod?.base ?? this.#modelBatch(selection.base);
				if (common) {
					commonLod = lod;
					commonBatch = base;
				}
				if (batch && batch !== base && !lod?.alternatives.some((level) => level.model === batch)) {
					this.#remove(batch, entry, row);
					slot = NO_SLOT;
					batch = undefined;
				}
				batch ??= base;
			}

			if (!batch) {
				continue;
			}

			if (lod && (lodChanged || resolve)) {
				let next = lod.base;
				if (lod.projected && view.projection) {
					const { pixelsPerUnit, perspective, view: camera } = view.projection;
					const radius = lod.base.radius * this.#scaleRadius(entry.scale, row);
					const depth = -(
						camera[2] * x[row] +
						camera[6] * y[row] +
						camera[10] * z[row] +
						camera[14]
					);
					next = projectedModel(
						lod, slot === NO_SLOT ? undefined : batch, radius,
						pixelsPerUnit, perspective ? depth : undefined
					);
				} else if (level >= 0) {
					next = level ? lod.alternatives[level - 1].model : lod.base;
				} else if (!lod.projected) {
					const dx = x[row] - (eye?.[0] ?? 0);
					const dy = y[row] - (eye?.[1] ?? 0);
					const dz = z[row] - (eye?.[2] ?? 0);
					const distance = dx * dx + dy * dy + dz * dz;
					for (const level of lod.alternatives) {
						if (distance < level.threshold) {
							break;
						}
						next = level.model;
					}
				}

				if (next !== batch) {
					if (slot !== NO_SLOT) {
						this.#remove(batch, entry, row);
					}

					batch = next;
					slot = NO_SLOT;
				}
			}

			const inserted = slot === NO_SLOT;
			if (inserted) {
				slot = this.#insert(batch, entry, row);
				changes = ALL_TRANSFORMS;
			}
			if (lod && (inserted || resolve)) {
				(entry.lods ??= [])[row] = lod;
			}

			if (changes & Change.Position) {
				this.#writePosition(batch, slot, x[row], y[row], z[row]);
			}

			if (changes & ALL_ATTRIBUTES) {
				this.#writeAttributes(batch, slot, entry, row, changes, inserted);
			}

			if (batch.transparentPrimitives && changes & DEPTH_TRANSFORMS) {
				this.#transparentRevision++;
			}
		}
	}

	#scaleRadius(scale: MeshPage['scale'], row: number): number {
		return scale
			? Math.max(Math.abs(scale.x[row]), Math.abs(scale.y[row]), Math.abs(scale.z[row]))
			: 1;
	}

	#updateBounds(entry: ScenePage, packPositions: boolean): void {
		entry.mesh.boundsDirty = false;
		const { x, y, z } = entry.position;
		const { slots, batches } = entry;
		const radius = entry.mesh.maxRadius;
		let minX = Infinity;
		let minY = Infinity;
		let minZ = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		let maxZ = -Infinity;
		let transparentChanged = false;

		for (let row = 0; row < entry.count; row++) {
			const px = x[row];
			const py = y[row];
			const pz = z[row];
			minX = Math.min(minX, px);
			minY = Math.min(minY, py);
			minZ = Math.min(minZ, pz);
			maxX = Math.max(maxX, px);
			maxY = Math.max(maxY, py);
			maxZ = Math.max(maxZ, pz);

			if (packPositions && slots[row] !== NO_SLOT) {
				const batch = batches[row]!;
				this.#writePosition(batch, slots[row], px, py, pz);

				transparentChanged ||= batch.transparentPrimitives !== undefined;
			}
		}

		this.#transparentRevision += Number(transparentChanged);

		const bounds = entry.mesh.bounds;
		bounds[0] = minX - radius;
		bounds[1] = minY - radius;
		bounds[2] = minZ - radius;
		bounds[3] = maxX + radius;
		bounds[4] = maxY + radius;
		bounds[5] = maxZ + radius;
	}

	#updatePositions(entry: ScenePage): void {
		const { x, y, z } = entry.position;
		const { slots, batches, count } = entry;
		let transparentChanged = false;

		for (let row = 0; row < count; row++) {
			const slot = slots[row];

			if (slot !== NO_SLOT) {
				const batch = batches[row]!;
				this.#writePosition(batch, slot, x[row], y[row], z[row]);

				transparentChanged ||= batch.transparentPrimitives !== undefined;
			}
		}

		this.#transparentRevision += Number(transparentChanged);
	}

	#writePosition(batch: SceneBatch, slot: number, x: number, y: number, z: number): void {
		const offset = slot * INSTANCE_POSITION_FLOATS;
		const stream = batch.positions;
		const data = stream.data;
		data[offset] = x;
		data[offset + 1] = y;
		data[offset + 2] = z;
		if (offset < stream.start) {
			if (stream.start === Infinity) {
				this.#markDirty(batch);
			}

			stream.start = offset;
		}

		const end = offset + INSTANCE_POSITION_FLOATS;
		if (end > stream.end) {
			stream.end = end;
		}
	}

	#writeAttributes(
		batch: SceneBatch,
		slot: number,
		entry: ScenePage,
		row: number,
		dirty: number,
		inserted: boolean
	): void {
		const layout = batch.layout;
		const offset = slot * layout.stride;
		const stream = batch.attributes;
		const data = stream.data;

		if (data.length === 0) {
			return;
		}

		if (layout.receiver >= 0) {
			data[offset + layout.receiver] = Number(!!entry.mesh.receives);
		}

		if (layout.animation >= 0 && dirty & Change.Animation) {
			const { animation, ids } = entry.mesh;

			packAnimation(
				data,
				offset + layout.animation,
				animation,
				row,
				ids[row],
				this.source.clips,
				this.source.now
			);
		}

		if (layout.rotation >= 0 && dirty & Change.Rotation) {
			const rotation = entry.rotation;
			data[offset] = rotation?.x[row] ?? 0;
			data[offset + 1] = rotation?.y[row] ?? 0;
			data[offset + 2] = rotation?.z[row] ?? 0;
			data[offset + 3] = rotation?.w[row] ?? 1;
		}

		if (layout.scale >= 0 && dirty & Change.Scale) {
			const base = offset + layout.scale;
			const scale = entry.scale;
			const x = (scale?.x[row] ?? 1) || ZERO_SCALE_FALLBACK;
			const y = (scale?.y[row] ?? 1) || ZERO_SCALE_FALLBACK;
			const z = (scale?.z[row] ?? 1) || ZERO_SCALE_FALLBACK;
			const previous =
				!inserted && mirrored(data[base], data[base + 1], data[base + 2]);
			const next = mirrored(x, y, z);

			if (next !== previous) {
				const variant = instanceVariant(batch);
				batch.mirroredCount += next ? 1 : -1;
				this.#batchesChanged ||= instanceVariant(batch) !== variant;
			}

			data[base] = x;
			data[base + 1] = y;
			data[base + 2] = z;
		}

		if (layout.tint >= 0 && dirty & Change.Tint) {
			const base = offset + layout.tint;
			const tint = entry.tint;
			data[base] = tint?.r[row] ?? 1;
			data[base + 1] = tint?.g[row] ?? 1;
			data[base + 2] = tint?.b[row] ?? 1;
			if (layout.tintWidth === 4) {
				data[base + 3] = tint?.a[row] ?? 1;
			}
		}

		markInstanceRange(stream, offset, offset + layout.stride);
		this.#markDirty(batch);
	}

	#markDirty(batch: SceneBatch): void {
		if (batch.dirtyAt !== this.#uploadRevision) {
			batch.dirtyAt = this.#uploadRevision;
			this.dirty.push(batch);
		}
	}

	#resolveLod(id: number): ReadyLod {
		let lod = this.#readyLods.get(id);
		if (!lod) {
			const { base, alternatives, projected, radius, bounds } = this.source.selections[id];
			lod = {
				base: this.#modelBatch(base),
				bounds,
				alternatives: alternatives.map(({ model, threshold }) => ({
					model: this.#modelBatch(model),
					threshold
				})),
				projected,
				radius
			};
			this.#readyLods.set(id, lod);
		}
		return lod;
	}

	#modelBatch(index: number): SceneBatch {
		const model = this.source.models[index - 1];
		let batch = this.#byModel.get(model);
		if (!batch) {
			batch = {
				...createBatch(model),
				layout: this.source.layouts[index - 1],
				dirtyAt: NO_SLOT,
				pages: [],
				rows: new Uint32Array(1)
			};
			this.#byModel.set(model, batch);
		}
		return batch;
	}

	#insert(batch: SceneBatch, page: ScenePage, row: number): number {
		this.#batchesChanged = true;
		const slot = batch.count++;
		batch.tintedCount += Number(page.tint !== undefined);
		batch.attributeCount += Number(page.hasAttributes);

		if (slot === 0) {
			batch.activeIndex = this.active.length;
			this.active.push(batch);

			if (batch.transparentPrimitives) {
				this.blended.add(batch);
			}
		}

		if (slot === batch.rows.length) {
			const capacity = slot * 2;
			const rows = new Uint32Array(capacity);
			const positions = new Float32Array(capacity * INSTANCE_POSITION_FLOATS);
			rows.set(batch.rows);
			positions.set(batch.positions.data);
			batch.rows = rows;
			batch.positions.data = positions;
		}

		const { stride } = batch.layout;
		const previousAttributes = batch.attributes.data;
		if (stride && slot * stride >= previousAttributes.length) {
			const attributes = new Float32Array(batch.rows.length * stride);
			attributes.set(previousAttributes);
			batch.attributes.data = attributes;
		}

		batch.pages[slot] = page;
		batch.rows[slot] = row;
		page.batches[row] = batch;
		page.slots[row] = slot;
		page.occupied[row >>> 5] |= 1 << (row & 31);

		return slot;
	}

	#remove(batch: SceneBatch, page: ScenePage, row: number): void {
		this.#batchesChanged = true;
		const slot = page.slots[row];
		const last = --batch.count;
		batch.tintedCount -= Number(page.tint !== undefined);
		batch.attributeCount -= Number(page.hasAttributes);
		const data = batch.attributes.data;
		if (page.scale) {
			const offset = slot * batch.layout.stride + batch.layout.scale;
			batch.mirroredCount -= Number(
				mirrored(data[offset], data[offset + 1], data[offset + 2])
			);
		}

		if (batch.transparentPrimitives) {
			this.#transparentRevision++;
		}
		page.slots[row] = NO_SLOT;
		page.batches[row] = undefined;
		if (page.lods) {
			page.lods[row] = undefined;
		}
		page.occupied[row >>> 5] &= ~(1 << (row & 31));

		if (slot !== last) {
			// Move the tail into the hole and repair the source page's slot for that row.
			const movedPage = batch.pages[last];
			const movedRow = batch.rows[last];
			batch.pages[slot] = movedPage;
			batch.rows[slot] = movedRow;
			movedPage.slots[movedRow] = slot;
			const position = slot * INSTANCE_POSITION_FLOATS;
			const lastPosition = last * INSTANCE_POSITION_FLOATS;
			const attribute = slot * batch.layout.stride;
			const lastAttribute = last * batch.layout.stride;
			batch.positions.data.copyWithin(
				position,
				lastPosition,
				lastPosition + INSTANCE_POSITION_FLOATS
			);
			markInstanceRange(batch.positions, position, position + INSTANCE_POSITION_FLOATS);
			if (data.length !== 0) {
				data.copyWithin(
					attribute,
					lastAttribute,
					lastAttribute + batch.layout.stride
				);
				markInstanceRange(
					batch.attributes,
					attribute,
					attribute + batch.layout.stride
				);
			}
			this.#markDirty(batch);
		}

		batch.pages.pop();

		if (last === 0) {
			const tail = this.active.pop() as SceneBatch;

			if (tail !== batch) {
				this.active[batch.activeIndex] = tail;
				tail.activeIndex = batch.activeIndex;
			}

			batch.activeIndex = NO_SLOT;
			this.blended.delete(batch);
		}
	}

	/** Subtract unordered candidates from the previous frame's occupied slots. */
	#removeMissing(entry: ScenePage, rows: Uint32Array, start: number, end: number): void {
		if (this.#removed.length < entry.occupied.length) {
			this.#removed = new Uint32Array(entry.occupied.length);
		}
		const removed = this.#removed;
		removed.set(entry.occupied);
		for (let i = start; i < end; i++) {
			const row = rows[i];
			removed[row >>> 5] &= ~(1 << (row & 31));
		}
		this.#removePage(entry, removed);
	}

	/** Visit only occupied rows, even when the camera sees very little of a page. */
	#removePage(entry: ScenePage, mask = entry.occupied): void {
		for (let i = 0; i < entry.occupied.length; i++) {
			let word = mask[i];
			while (word) {
				const row = (i << 5) + 31 - Math.clz32(word & -word);
				this.#remove(entry.batches[row]!, entry, row);
				word &= word - 1;
			}
		}
	}
}
