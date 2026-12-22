import type { AssetStore } from '@dark-star/assets';
import type { World } from '@dark-star/ecs';
import {
	classifyFrustumBounds,
	filterFrustumSpheres,
	sphereInFrustum,
	type FrustumPages3
} from '@dark-star/spatial';

import {
	createBatch,
	INSTANCE_ATTRIBUTE_FLOATS,
	INSTANCE_POSITION_FLOATS,
	instanceVariant,
	markInstanceRange,
	type ModelBatch
} from '../graphics/frame';
import { ALL_PLANES, OUTSIDE_FRUSTUM } from '../matrix';
import type { ModelAsset } from '../model';
import type { ModelLods } from '../model-lods';
import type { MeshRows } from '../renderer.resource';

type Table = MeshRows['query']['tables'][number];
type Page = Table['pages'][number];
type Column = ArrayLike<number>;
type VectorColumns = { x: Column; y: Column; z: Column };

const MeshColumn = {
	Membership: 0,
	Asset: 1,
	Position: 2,
	Rotation: 3,
	Scale: 4,
	Tint: 5,
	Layers: 6
} as const;

const Change = {
	Membership: 1 << MeshColumn.Membership,
	Asset: 1 << MeshColumn.Asset,
	Position: 1 << MeshColumn.Position,
	Rotation: 1 << MeshColumn.Rotation,
	Scale: 1 << MeshColumn.Scale,
	Tint: 1 << MeshColumn.Tint,
	Layers: 1 << MeshColumn.Layers
} as const;

const ALL_ATTRIBUTES = Change.Rotation | Change.Scale | Change.Tint;
const ALL_TRANSFORMS = Change.Position | ALL_ATTRIBUTES;
const ALL_TRANSFORM_CHANGES = Change.Membership | Change.Asset | ALL_TRANSFORMS | Change.Layers;
const NO_SLOT = -1;
const ZERO_SCALE_FALLBACK = 1e-8;
const DEPTH_TRANSFORMS = Change.Position | Change.Rotation | Change.Scale;

const mirrored = (x: number, y: number, z: number): boolean => (x < 0 !== y < 0) !== z < 0;

interface SceneBatch extends ModelBatch {
	dirtyAt: number;
	readonly pages: ScenePage[];
	rows: Uint32Array;
}

interface ReadyLod {
	readonly base: SceneBatch;
	readonly alternatives: readonly { batch: SceneBatch; threshold: number }[];
	readonly projected: boolean;
	readonly radius: number;
}

export interface LodProjection {
	readonly view: Float32Array;
	pixelsPerUnit: number;
	perspective: boolean;
}

interface SceneView {
	candidates?: FrustumPages3;
	readonly planes: Float32Array;
	readonly layers: number;
	readonly eye?: Float32Array;
	readonly projection?: LodProjection;
	readonly changed: boolean;
	readonly layersChanged: boolean;
}

interface ScenePage {
	readonly ids: Column;
	readonly position: VectorColumns;
	readonly rotation?: VectorColumns & { w: Column };
	readonly scale?: VectorColumns;
	readonly tint?: { r: Column; g: Column; b: Column; a: Column };
	readonly hasAttributes: boolean;
	readonly layers?: Column;
	readonly slots: Int32Array;
	readonly occupied: Uint32Array;
	readonly batches: (SceneBatch | undefined)[];
	assets: Set<number>;
	assetsDirty: boolean;
	lods?: (ReadyLod | undefined)[];
	readonly tableId: number;
	readonly pageId: number;
	readonly revisions: Float64Array;
	readonly bounds: Float64Array;
	boundsDirty: boolean;
	planeMask: number;
	maxRadius: number;
	uniformRadius: boolean;
	count: number;
	seen: number;
}

interface SceneAsset {
	model?: ModelAsset;
	batch?: SceneBatch;
	readonly pages: Set<ScenePage>;
}

const readPageColumn = <T>(page: Page, index: number): T | undefined =>
	page.columns[index]?.getBatch(true) as T | undefined;

/** Owns packed render instances and tracks their source pages across frames. */
export class SceneBatches {
	public readonly active: ModelBatch[] = [];
	public readonly dirty: ModelBatch[] = [];
	public readonly blended = new Set<ModelBatch>();

	readonly #pages = new Map<Page, ScenePage>();
	readonly #layouts = new WeakMap<Table, readonly number[]>();
	readonly #byAssetId = new Map<number, SceneAsset>();
	readonly #byModel = new Map<ModelAsset, SceneBatch>();
	readonly #readyLods = new Map<number, ReadyLod | null>();
	#padding = 0;
	#removed = new Uint32Array(0);
	#rows = new Uint32Array(0);
	#assetRevision = -1;
	#batchRevision = 0;
	#uploadRevision = 0;
	#transparentRevision = 0;
	#batchesChanged = false;
	#viewLayers = -1;
	#scan = 0;

	public constructor(
		public readonly assets: AssetStore<ModelAsset>,
		public readonly registry: World['registry'],
		public readonly lods?: ModelLods,
		public readonly modelReady?: (model: ModelAsset) => boolean,
		private readonly frustum?: FrustumPages3
	) {}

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

		for (const page of this.#pages.values()) {
			if (page.planeMask !== OUTSIDE_FRUSTUM) {
				count += page.count;
			}
		}

		return count;
	}

	/** Updates page visibility and the affected instance ranges. */
	public update(
		rows: MeshRows,
		planes: Float32Array,
		layers: number,
		viewChanged: boolean,
		eye?: Float32Array,
		modelsReady = false,
		projection?: LodProjection
	): boolean {
		const revision = this.assets.revision;
		const assetsChanged = revision !== this.#assetRevision || modelsReady;
		const layersChanged = layers !== this.#viewLayers;
		const view: SceneView = {
			planes,
			layers,
			eye,
			projection,
			candidates: undefined,
			changed: viewChanged,
			layersChanged
		};
		const scan = ++this.#scan;
		let seenPages = 0;
		let maxRadius = 0;
		let changed = viewChanged || layersChanged;

		if (assetsChanged) {
			this.#refreshAssets(revision !== this.#assetRevision);
		}

		for (const table of rows.query.tables) {
			let layout = this.#layouts.get(table);

			if (layout === undefined) {
				layout = [
					0,
					...rows.layout.map((id) => this.registry.getComponentColumnIndex(id, table.id))
				];
				this.#layouts.set(table, layout);
			}

			for (const page of table.pages) {
				if (!page?.count) {
					continue;
				}

				seenPages++;
				let entry = this.#pages.get(page);

				if (entry === undefined) {
					entry = this.#createPage(page, layout, table);
					this.#pages.set(page, entry);
				}

				entry.seen = scan;
				let dirty = 0;

				if (entry.count !== page.count) {
					dirty |= Change.Membership;
				}

				for (let index = 0; index < layout.length; index++) {
					const column = layout[index];

					if (column < 0) {
						continue;
					}

					const stamp = page.getChangeRevision(column);

					if (stamp !== entry.revisions[index]) {
						entry.revisions[index] = stamp;
						dirty |= 1 << index;
					}
				}

				if (dirty & (Change.Asset | Change.Membership)) {
					this.#trackAssets(entry, page.count);
				}

				if (entry.assetsDirty) {
					dirty |= Change.Asset;
					entry.assetsDirty = false;
				}

				if (dirty || viewChanged || layersChanged) {
					this.#updatePage(entry, page.count, dirty, view);
					changed = true;
				}
				maxRadius = Math.max(maxRadius, entry.maxRadius);
			}
		}

		this.#padding = maxRadius;

		if (seenPages !== this.#pages.size) {
			for (const [page, entry] of this.#pages) {
				if (entry.seen !== scan) {
					this.#removePage(entry);
					this.#trackAssets(entry, 0);
					this.#pages.delete(page);
					changed = true;
				}
			}
		}

		this.#assetRevision = revision;
		this.#viewLayers = layers;

		if (this.#batchesChanged) {
			this.#batchRevision++;
			this.#batchesChanged = false;
		}

		return changed;
	}

	/** Forgets GPU state as soon as the owning asset is unloaded. */
	public release(model: ModelAsset): ModelBatch | undefined {
		const batch = this.#byModel.get(model);
		this.#byModel.delete(model);

		return batch;
	}

	public clear(): void {
		this.#padding = 0;
		this.#pages.clear();
		this.#byAssetId.clear();
		this.#byModel.clear();
		this.#readyLods.clear();
		this.active.length = 0;
		this.finishUploads();
		this.blended.clear();
	}

	#createPage(page: Page, columns: readonly number[], table: Table): ScenePage {
		return {
			tableId: table.id,
			pageId: page.id,
			ids: readPageColumn<{ asset: Column }>(page, columns[MeshColumn.Asset])!.asset,
			position: readPageColumn<VectorColumns>(page, columns[MeshColumn.Position])!,
			rotation: readPageColumn<ScenePage['rotation']>(page, columns[MeshColumn.Rotation]),
			scale: readPageColumn<VectorColumns>(page, columns[MeshColumn.Scale]),
			tint: readPageColumn<ScenePage['tint']>(page, columns[MeshColumn.Tint]),
			hasAttributes:
				columns[MeshColumn.Rotation] >= 0 ||
				columns[MeshColumn.Scale] >= 0 ||
				columns[MeshColumn.Tint] >= 0,
			layers: readPageColumn<{ mask: Column }>(page, columns[MeshColumn.Layers])?.mask,
			slots: new Int32Array(table.pageCapacity).fill(NO_SLOT),
			occupied: new Uint32Array(Math.ceil(table.pageCapacity / 32)),
			batches: [],
			assets: new Set(),
			assetsDirty: false,
			revisions: new Float64Array(columns.length),
			bounds: new Float64Array(6),
			boundsDirty: true,
			planeMask: OUTSIDE_FRUSTUM,
			maxRadius: 0,
			uniformRadius: false,
			count: 0,
			seen: 0
		};
	}

	#trackAssets(page: ScenePage, count: number): void {
		const ids = new Set<number>();

		for (let row = 0; row < count; row++) {
			ids.add(page.ids[row]);
		}

		// A page also depends on the availability of its configured LOD alternatives.
		if (this.lods?.size) {
			for (const id of [...ids]) {
				for (const level of this.lods.get(id)?.levels ?? []) {
					ids.add(level.asset);
				}
			}
		}

		for (const id of ids) {
			let entry = this.#byAssetId.get(id);

			if (!entry) {
				const model = this.assets.get(id);
				entry = { model, batch: this.#modelBatch(model), pages: new Set() };
				this.#byAssetId.set(id, entry);
			}

			entry.pages.add(page);
		}

		for (const id of page.assets) {
			if (!ids.has(id)) {
				const entry = this.#byAssetId.get(id)!;
				entry.pages.delete(page);

				if (entry.pages.size === 0) {
					this.#byAssetId.delete(id);
					this.#readyLods.clear();
				}
			}
		}

		page.assets = ids;
	}

	#refreshAssets(decodedChanged: boolean): void {
		let changed = false;

		for (const [id, entry] of this.#byAssetId) {
			const model = decodedChanged ? this.assets.get(id) : entry.model;

			if (model === entry.model && (entry.batch || model === undefined)) {
				continue;
			}

			const batch = this.#modelBatch(model);
			entry.model = model;

			if (batch !== entry.batch) {
				entry.batch = batch;
				changed = true;

				for (const page of entry.pages) {
					page.assetsDirty = true;
				}
			}
		}

		if (changed) {
			this.#readyLods.clear();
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

			for (let row = 0; row < count; row++) {
				const id = entry.ids[row];
				const lod = this.lods?.size ? this.#resolveLod(id) : undefined;
				const batch = lod?.base ?? this.#byAssetId.get(id)?.batch;
				const previous = entry.batches[row];

				if (lod && lod.alternatives.length !== 0) {
					(entry.lods ??= [])[row] = lod;

					if (previous) {
						// Keep the existing slot until visibility and distance select its replacement.
						continue;
					}
				}

				if (batch !== previous) {
					if (previous && entry.slots[row] !== NO_SLOT) {
						this.#remove(previous, entry, row);
					}

					entry.batches[row] = batch;
				}
			}
		}

		entry.boundsDirty ||= !!(dirty & Change.Position);

		if (dirty & (Change.Asset | Change.Scale)) {
			let radius = 0;
			let smallest = Infinity;
			const scale = entry.scale;

			for (let row = 0; row < count; row++) {
				const batch = entry.batches[row];

				if (batch) {
					const modelRadius = entry.lods?.[row]?.radius ?? batch.radius;
					const scaled = modelRadius * this.#scaleRadius(scale, row);
					radius = Math.max(radius, scaled);
					smallest = Math.min(smallest, scaled);
				}
			}

			entry.boundsDirty ||= radius !== entry.maxRadius;
			entry.maxRadius = radius;
			entry.uniformRadius = smallest === radius;
		}

		const previous = entry.planeMask;
		const lodChanged =
			entry.lods !== undefined &&
			(view.changed || !!(dirty & (Change.Asset | Change.Position | Change.Scale)));

		// A moving boundary page can use the index or test the six planes
		// directly, avoiding a second scan just to recompute its box.
		if (this.frustum && entry.boundsDirty && previous > 0) {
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

		if (entry.boundsDirty) {
			this.#updateBounds(entry, packedPositions);
		}

		const planeMask = classifyFrustumBounds(view.planes, entry.bounds);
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

		const cullingChanged = view.changed || !!(dirty & (Change.Position | Change.Scale));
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

	/** Resolve boundary rows in page order, running at most one spatial query per view. */
	#updateBoundary(entry: ScenePage, view: SceneView, dirty: number, lodChanged: boolean): void {
		if (this.frustum) {
			// A page larger than the query padding falls through to direct tests.
			const hits = (view.candidates ??= this.frustum.query(
				view.planes, Math.max(this.#padding, entry.maxRadius)
			));
			const match = hits.findPage(
				entry.tableId,
				entry.pageId,
				entry.count,
				entry.revisions[MeshColumn.Membership],
				entry.maxRadius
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
			view.planes, entry.planeMask, entry.position, entry.maxRadius, entry.count, this.#rows
		);
		this.#removeMissing(entry, this.#rows, 0, end);
		this.#updateRows(
			entry, dirty, view, entry.uniformRadius ? 0 : entry.planeMask,
			false, lodChanged, 0, end, this.#rows
		);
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

		for (let index = start; index < end; index++) {
			const row = order ? order[index] : index;
			let batch = entry.batches[row];

			if (!batch) {
				continue;
			}

			let slot = entry.slots[row];
			let changes = dirty;
			const lod = entry.lods?.[row];

			const visible = stable
				? slot !== NO_SLOT
				: (!masks || (masks[row] & view.layers) !== 0) &&
					(planeMask === 0 ||
						sphereInFrustum(
							view.planes,
							planeMask,
							x[row],
							y[row],
							z[row],
							(lod?.radius ?? batch.radius) * this.#scaleRadius(entry.scale, row)
						));

			if (!visible) {
				if (slot !== NO_SLOT) {
					this.#remove(batch, entry, row);
				}

				continue;
			}

			if (lod && (lodChanged || slot === NO_SLOT)) {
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
					const diameter = perspective
						? (radius * pixelsPerUnit) / Math.max(1e-6, depth - radius)
						: radius * pixelsPerUnit;
					let coarsening = next === batch;
					for (const level of lod.alternatives) {
						const margin = slot === NO_SLOT ? 1 : coarsening ? 0.9 : 1.1;
						if (diameter > level.threshold * margin) {
							break;
						}
						next = level.batch;
						coarsening ||= next === batch;
					}
				} else if (!lod.projected) {
					const dx = x[row] - (eye?.[0] ?? 0);
					const dy = y[row] - (eye?.[1] ?? 0);
					const dz = z[row] - (eye?.[2] ?? 0);
					const distance = dx * dx + dy * dy + dz * dz;
					for (const level of lod.alternatives) {
						if (distance < level.threshold) {
							break;
						}
						next = level.batch;
					}
				}

				if (next !== batch) {
					if (slot !== NO_SLOT) {
						this.#remove(batch, entry, row);
					}

					batch = next;
					entry.batches[row] = next;
					slot = NO_SLOT;
				}
			}

			const inserted = slot === NO_SLOT;
			if (inserted) {
				slot = this.#insert(batch, entry, row);
				changes = ALL_TRANSFORMS;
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

	#scaleRadius(scale: VectorColumns | undefined, row: number): number {
		return scale
			? Math.max(Math.abs(scale.x[row]), Math.abs(scale.y[row]), Math.abs(scale.z[row]))
			: 1;
	}

	#updateBounds(entry: ScenePage, packPositions: boolean): void {
		entry.boundsDirty = false;
		const { x, y, z } = entry.position;
		const { slots, batches } = entry;
		const radius = entry.maxRadius;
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

		const bounds = entry.bounds;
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
		const offset = slot * INSTANCE_ATTRIBUTE_FLOATS;
		const stream = batch.attributes;
		const data = stream.data;

		if (data.length === 0) {
			return;
		}

		if (dirty & Change.Rotation) {
			const rotation = entry.rotation;
			data[offset] = rotation?.x[row] ?? 0;
			data[offset + 1] = rotation?.y[row] ?? 0;
			data[offset + 2] = rotation?.z[row] ?? 0;
			data[offset + 3] = rotation?.w[row] ?? 1;
		}

		if (dirty & Change.Scale) {
			const scale = entry.scale;
			const x = (scale?.x[row] ?? 1) || ZERO_SCALE_FALLBACK;
			const y = (scale?.y[row] ?? 1) || ZERO_SCALE_FALLBACK;
			const z = (scale?.z[row] ?? 1) || ZERO_SCALE_FALLBACK;
			const previous =
				!inserted && mirrored(data[offset + 4], data[offset + 5], data[offset + 6]);
			const next = mirrored(x, y, z);

			if (next !== previous) {
				const variant = instanceVariant(batch);
				batch.mirroredCount += next ? 1 : -1;
				this.#batchesChanged ||= instanceVariant(batch) !== variant;
			}

			data[offset + 4] = x;
			data[offset + 5] = y;
			data[offset + 6] = z;
		}

		if (dirty & Change.Tint) {
			const tint = entry.tint;
			data[offset + 7] = tint?.r[row] ?? 1;
			data[offset + 8] = tint?.g[row] ?? 1;
			data[offset + 9] = tint?.b[row] ?? 1;
			data[offset + 10] = tint?.a[row] ?? 1;
		}

		markInstanceRange(stream, offset, offset + INSTANCE_ATTRIBUTE_FLOATS);
		this.#markDirty(batch);
	}

	#markDirty(batch: SceneBatch): void {
		if (batch.dirtyAt !== this.#uploadRevision) {
			batch.dirtyAt = this.#uploadRevision;
			this.dirty.push(batch);
		}
	}

	#resolveLod(id: number): ReadyLod | undefined {
		const config = this.lods?.get(id);

		if (config === undefined) {
			return undefined;
		}

		const cached = this.#readyLods.get(id);

		if (cached !== undefined) {
			return cached ?? undefined;
		}

		let base = this.#byAssetId.get(id)?.batch;
		let radius = base?.radius ?? 0;
		const alternatives: { batch: SceneBatch; threshold: number }[] = [];

		for (const level of config.levels) {
			const batch = this.#byAssetId.get(level.asset)?.batch;

			if (!batch) {
				continue;
			}

			if (base) {
				alternatives.push({ batch, threshold: level.threshold });
			} else {
				base = batch;
			}

			radius = Math.max(radius, batch.radius);
		}

		const lod = base && { base, alternatives, radius, projected: config.projected };
		this.#readyLods.set(id, lod ?? null);

		return lod;
	}

	#modelBatch(model: ModelAsset | undefined): SceneBatch | undefined {
		let batch: SceneBatch | undefined;

		if (model !== undefined) {
			batch = this.#byModel.get(model);

			if (batch === undefined && (this.modelReady?.(model) ?? true)) {
				const prepared = createBatch(model);

				if (prepared.primitives.length !== 0) {
					batch = {
						...prepared,
						dirtyAt: NO_SLOT,
						pages: [],
						rows: new Uint32Array(1)
					};
					this.#byModel.set(model, batch);
				}
			}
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

		const previousAttributes = batch.attributes.data;
		if (
			(page.hasAttributes || previousAttributes.length !== 0) &&
			slot * INSTANCE_ATTRIBUTE_FLOATS >= previousAttributes.length
		) {
			const attributes = new Float32Array(batch.rows.length * INSTANCE_ATTRIBUTE_FLOATS);
			attributes.set(previousAttributes);

			if (previousAttributes.length === 0 && slot !== 0) {
				// Earlier rows used the translation-only format. Fill their identity transforms.
				for (
					let offset = 0;
					offset < slot * INSTANCE_ATTRIBUTE_FLOATS;
					offset += INSTANCE_ATTRIBUTE_FLOATS
				) {
					attributes.fill(1, offset + 3, offset + INSTANCE_ATTRIBUTE_FLOATS);
				}

				markInstanceRange(batch.attributes, 0, slot * INSTANCE_ATTRIBUTE_FLOATS);
			}

			batch.attributes.data = attributes;
		}

		batch.pages[slot] = page;
		batch.rows[slot] = row;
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
			const offset = slot * INSTANCE_ATTRIBUTE_FLOATS;
			batch.mirroredCount -= Number(
				mirrored(data[offset + 4], data[offset + 5], data[offset + 6])
			);
		}

		if (batch.transparentPrimitives) {
			this.#transparentRevision++;
		}
		page.slots[row] = NO_SLOT;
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
			const attribute = slot * INSTANCE_ATTRIBUTE_FLOATS;
			const lastAttribute = last * INSTANCE_ATTRIBUTE_FLOATS;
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
					lastAttribute + INSTANCE_ATTRIBUTE_FLOATS
				);
				markInstanceRange(
					batch.attributes,
					attribute,
					attribute + INSTANCE_ATTRIBUTE_FLOATS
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
