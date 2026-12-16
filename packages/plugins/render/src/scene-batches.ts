import type { AssetStore } from '@dark-star/assets';
import type { World } from '@dark-star/ecs';

import {
	createBatch,
	INSTANCE_ATTRIBUTE_FLOATS,
	INSTANCE_POSITION_FLOATS,
	markInstanceRange,
	type ModelBatch
} from './graphics/frame';
import { classifyBounds, OUTSIDE_FRUSTUM, sphereVisible } from './matrix';
import type { ModelAsset } from './model';
import type { ModelLods } from './model-lods';
import type { MeshRows } from './renderer.resource';
import { MIN_GROUPED_ROWS, SpatialGroups } from './spatial-groups';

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

interface SceneBatch extends ModelBatch {
	activeIndex: number;
	readonly hasBlend: boolean;
	readonly pages: ScenePage[];
	rows: Uint32Array;
}

interface ReadyLod {
	readonly base: SceneBatch;
	readonly alternatives: readonly { batch: SceneBatch; distanceSquared: number }[];
	readonly radius: number;
}

interface SceneView {
	readonly planes: Float32Array;
	readonly layers: number;
	readonly eye?: Float32Array;
	readonly changed: boolean;
	readonly layersChanged: boolean;
}

interface ScenePage {
	readonly ids: Column;
	readonly position: VectorColumns;
	readonly rotation?: VectorColumns & { w: Column };
	readonly scale?: VectorColumns;
	readonly tint?: { r: Column; g: Column; b: Column; a: Column };
	readonly layers?: Column;
	readonly slots: Int32Array;
	readonly batches: (SceneBatch | undefined)[];
	lods?: (ReadyLod | undefined)[];
	spatial?: SpatialGroups;
	readonly revisions: Float64Array;
	readonly bounds: Float64Array;
	planeMask: number;
	maxRadius: number;
	count: number;
	seen: number;
}

const readPageColumn = <T>(page: Page, index: number): T | undefined =>
	page.columns[index]?.getBatch(true) as T | undefined;

/** Owns packed render instances and tracks their source pages across frames. */
export class SceneBatches {
	public readonly active: ModelBatch[] = [];
	public readonly blended = new Set<ModelBatch>();

	readonly #pages = new Map<Page, ScenePage>();
	readonly #layouts = new WeakMap<Table, readonly number[]>();
	readonly #byAssetId = new Map<number, SceneBatch | null>();
	readonly #byModel = new Map<ModelAsset, SceneBatch>();
	readonly #readyLods = new Map<number, ReadyLod | null>();
	#assetRevision = -1;
	#viewLayers = -1;
	#scan = 0;

	public constructor(
		public readonly assets: AssetStore<ModelAsset>,
		public readonly registry: World['registry'],
		public readonly lods?: ModelLods
	) {}

	/** Updates page visibility and the affected instance ranges. */
	public update(
		rows: MeshRows,
		planes: Float32Array,
		layers: number,
		viewChanged: boolean,
		eye?: Float32Array
	): boolean {
		const revision = this.assets.revision;
		const assetsChanged = revision !== this.#assetRevision;
		const layersChanged = layers !== this.#viewLayers;
		const view: SceneView = { planes, layers, eye, changed: viewChanged, layersChanged };
		const scan = ++this.#scan;
		let seenPages = 0;
		let changed = viewChanged || layersChanged;

		if (assetsChanged) {
			this.#byAssetId.clear();
			this.#readyLods.clear();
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
					entry = this.#createPage(page, layout, table.pageCapacity);
					this.#pages.set(page, entry);
				}

				entry.seen = scan;
				let dirty = assetsChanged ? Change.Asset : 0;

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

				if (dirty || viewChanged || layersChanged) {
					this.#updatePage(entry, page.count, dirty, view);
					changed = true;
				}
			}
		}

		if (seenPages !== this.#pages.size) {
			for (const [page, entry] of this.#pages) {
				if (entry.seen !== scan) {
					this.#removePage(entry);
					this.#pages.delete(page);
					changed = true;
				}
			}
		}

		this.#assetRevision = revision;
		this.#viewLayers = layers;

		return changed;
	}

	/** Forgets GPU state as soon as the owning asset is unloaded. */
	public release(model: ModelAsset): ModelBatch | undefined {
		const batch = this.#byModel.get(model);
		this.#byModel.delete(model);

		return batch;
	}

	public clear(): void {
		this.#pages.clear();
		this.#byAssetId.clear();
		this.#byModel.clear();
		this.#readyLods.clear();
		this.active.length = 0;
		this.blended.clear();
	}

	#createPage(page: Page, columns: readonly number[], capacity: number): ScenePage {
		return {
			ids: readPageColumn<{ asset: Column }>(page, columns[MeshColumn.Asset])!.asset,
			position: readPageColumn<VectorColumns>(page, columns[MeshColumn.Position])!,
			rotation: readPageColumn<ScenePage['rotation']>(page, columns[MeshColumn.Rotation]),
			scale: readPageColumn<VectorColumns>(page, columns[MeshColumn.Scale]),
			tint: readPageColumn<ScenePage['tint']>(page, columns[MeshColumn.Tint]),
			layers: readPageColumn<{ mask: Column }>(page, columns[MeshColumn.Layers])?.mask,
			slots: new Int32Array(capacity).fill(NO_SLOT),
			batches: [],
			revisions: new Float64Array(columns.length),
			bounds: new Float64Array(6),
			planeMask: OUTSIDE_FRUSTUM,
			maxRadius: 0,
			count: 0,
			seen: 0
		};
	}

	#updatePage(entry: ScenePage, count: number, dirty: number, view: SceneView): void {
		if (dirty & Change.Membership) {
			// ECS compaction can replace the entity assigned to any row of this page.
			this.#removePage(entry);
			entry.batches.length = count;
			entry.count = count;
			entry.spatial = undefined;
			dirty = ALL_TRANSFORM_CHANGES;
		}

		if (dirty & Change.Asset) {
			entry.lods = undefined;

			for (let row = 0; row < count; row++) {
				const id = entry.ids[row];
				const lod = this.lods?.size ? this.#resolveLod(id) : undefined;
				const batch = lod?.base ?? this.#batch(id);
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

		if (dirty & (Change.Asset | Change.Scale)) {
			let radius = 0;
			const scale = entry.scale;

			for (let row = 0; row < count; row++) {
				const batch = entry.batches[row];

				if (batch) {
					const modelRadius = entry.lods?.[row]?.radius ?? batch.radius;
					radius = Math.max(radius, modelRadius * this.#scaleRadius(scale, row));
				}
			}

			entry.maxRadius = radius;
		}

		if (dirty & (Change.Asset | Change.Position | Change.Scale)) {
			this.#updateBounds(entry);
			entry.spatial?.invalidate();
		}

		const previous = entry.planeMask;
		const planeMask = classifyBounds(view.planes, entry.bounds);
		entry.planeMask = planeMask;

		if (planeMask === OUTSIDE_FRUSTUM) {
			if (previous !== OUTSIDE_FRUSTUM) {
				this.#removePage(entry);
			}

			if (entry.spatial) {
				entry.spatial.active = false;
			}

			return;
		}

		const lodChanged =
			entry.lods !== undefined &&
			(view.changed || !!(dirty & (Change.Asset | Change.Position)));
		const cullingChanged = view.changed || !!(dirty & (Change.Position | Change.Scale));
		const visibilityStable = !view.layersChanged && !(dirty & (Change.Asset | Change.Layers));

		if (planeMask !== 0 && count >= MIN_GROUPED_ROWS) {
			const spatial = (entry.spatial ??= new SpatialGroups(
				entry.position,
				count,
				entry.maxRadius
			));
			spatial.refit(entry.position, entry.maxRadius);

			for (const group of spatial.groups) {
				const mask = classifyBounds(view.planes, group.bounds);

				if (mask === OUTSIDE_FRUSTUM) {
					if (!spatial.active || group.planeMask !== OUTSIDE_FRUSTUM) {
						this.#removeRange(entry, group.start, group.end, spatial.order);
					}
				} else {
					const stable =
						spatial.active &&
						visibilityStable &&
						group.planeMask === mask &&
						(mask === 0 || !cullingChanged);

					if (!stable || lodChanged || dirty & ALL_TRANSFORMS) {
						this.#updateRows(
							entry,
							dirty,
							view,
							mask,
							stable,
							lodChanged,
							group.start,
							group.end,
							spatial.order
						);
					}
				}

				group.planeMask = mask;
			}

			spatial.active = true;

			return;
		}

		if (entry.spatial) {
			entry.spatial.active = false;
		}

		const stable =
			visibilityStable && previous === planeMask && (planeMask === 0 || !cullingChanged);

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
						sphereVisible(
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
				const dx = x[row] - (eye?.[0] ?? 0);
				const dy = y[row] - (eye?.[1] ?? 0);
				const dz = z[row] - (eye?.[2] ?? 0);
				const distance = dx * dx + dy * dy + dz * dz;
				let next = lod.base;

				for (const level of lod.alternatives) {
					if (distance < level.distanceSquared) {
						break;
					}

					next = level.batch;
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

			if (slot === NO_SLOT) {
				slot = this.#insert(batch, entry, row);
				changes = ALL_TRANSFORMS;
			}

			if (changes & Change.Position) {
				this.#writePosition(batch, slot, x[row], y[row], z[row]);
			}

			if (changes & ALL_ATTRIBUTES) {
				this.#writeAttributes(batch, slot, entry, row, changes);
			}
		}
	}

	#scaleRadius(scale: VectorColumns | undefined, row: number): number {
		return scale
			? Math.max(Math.abs(scale.x[row]), Math.abs(scale.y[row]), Math.abs(scale.z[row]))
			: 1;
	}

	#updateBounds(entry: ScenePage): void {
		const { x, y, z } = entry.position;
		const radius = entry.maxRadius;
		let minX = Infinity;
		let minY = Infinity;
		let minZ = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		let maxZ = -Infinity;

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
		}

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

		for (let row = 0; row < count; row++) {
			const slot = slots[row];

			if (slot !== NO_SLOT) {
				this.#writePosition(batches[row]!, slot, x[row], y[row], z[row]);
			}
		}
	}

	#writePosition(batch: SceneBatch, slot: number, x: number, y: number, z: number): void {
		const offset = slot * INSTANCE_POSITION_FLOATS;
		const stream = batch.positions;
		const data = stream.data;
		data[offset] = x;
		data[offset + 1] = y;
		data[offset + 2] = z;
		markInstanceRange(stream, offset, offset + INSTANCE_POSITION_FLOATS);
	}

	#writeAttributes(
		batch: SceneBatch,
		slot: number,
		entry: ScenePage,
		row: number,
		dirty: number
	): void {
		const offset = slot * INSTANCE_ATTRIBUTE_FLOATS;
		const stream = batch.attributes;
		const data = stream.data;

		if (dirty & Change.Rotation) {
			const rotation = entry.rotation;
			data[offset] = rotation?.x[row] ?? 0;
			data[offset + 1] = rotation?.y[row] ?? 0;
			data[offset + 2] = rotation?.z[row] ?? 0;
			data[offset + 3] = rotation?.w[row] ?? 1;
		}

		if (dirty & Change.Scale) {
			const scale = entry.scale;
			data[offset + 4] = (scale?.x[row] ?? 1) || ZERO_SCALE_FALLBACK;
			data[offset + 5] = (scale?.y[row] ?? 1) || ZERO_SCALE_FALLBACK;
			data[offset + 6] = (scale?.z[row] ?? 1) || ZERO_SCALE_FALLBACK;
		}

		if (dirty & Change.Tint) {
			const tint = entry.tint;
			data[offset + 7] = tint?.r[row] ?? 1;
			data[offset + 8] = tint?.g[row] ?? 1;
			data[offset + 9] = tint?.b[row] ?? 1;
			data[offset + 10] = tint?.a[row] ?? 1;
		}

		markInstanceRange(stream, offset, offset + INSTANCE_ATTRIBUTE_FLOATS);
	}

	#resolveLod(id: number): ReadyLod | undefined {
		const levels = this.lods?.get(id);

		if (levels === undefined) {
			return undefined;
		}

		const cached = this.#readyLods.get(id);

		if (cached !== undefined) {
			return cached ?? undefined;
		}

		let base = this.#batch(id);
		let radius = base?.radius ?? 0;
		const alternatives: { batch: SceneBatch; distanceSquared: number }[] = [];

		for (const level of levels) {
			const batch = this.#batch(level.asset);

			if (!batch) {
				continue;
			}

			if (base) {
				alternatives.push({ batch, distanceSquared: level.distanceSquared });
			} else {
				base = batch;
			}

			radius = Math.max(radius, batch.radius);
		}

		const lod = base && { base, alternatives, radius };
		this.#readyLods.set(id, lod ?? null);

		return lod;
	}

	#batch(id: number): SceneBatch | undefined {
		const cached = this.#byAssetId.get(id);

		if (cached !== undefined) {
			return cached ?? undefined;
		}

		const model = this.assets.get(id);
		let batch: SceneBatch | undefined;

		if (model !== undefined) {
			batch = this.#byModel.get(model);

			if (batch === undefined) {
				const prepared = createBatch(model);

				if (prepared.primitives.length !== 0) {
					batch = {
						...prepared,
						activeIndex: NO_SLOT,
						hasBlend: prepared.primitives.some((primitive) => primitive.blend),
						pages: [],
						rows: new Uint32Array(1)
					};
					this.#byModel.set(model, batch);
				}
			}
		}

		this.#byAssetId.set(id, batch ?? null);

		return batch;
	}

	#insert(batch: SceneBatch, page: ScenePage, row: number): number {
		const slot = batch.count++;
		batch.tintedCount += Number(page.tint !== undefined);
		batch.scaledCount += Number(page.scale !== undefined);

		if (slot === 0) {
			batch.activeIndex = this.active.length;
			this.active.push(batch);

			if (batch.hasBlend) {
				this.blended.add(batch);
			}
		}

		if (slot === batch.rows.length) {
			const capacity = slot * 2;
			const rows = new Uint32Array(capacity);
			const positions = new Float32Array(capacity * INSTANCE_POSITION_FLOATS);
			const attributes = new Float32Array(capacity * INSTANCE_ATTRIBUTE_FLOATS);
			rows.set(batch.rows);
			positions.set(batch.positions.data);
			attributes.set(batch.attributes.data);
			batch.rows = rows;
			batch.positions.data = positions;
			batch.attributes.data = attributes;
		}

		batch.pages[slot] = page;
		batch.rows[slot] = row;
		page.slots[row] = slot;

		return slot;
	}

	#remove(batch: SceneBatch, page: ScenePage, row: number): void {
		const slot = page.slots[row];
		const last = --batch.count;
		batch.tintedCount -= Number(page.tint !== undefined);
		batch.scaledCount -= Number(page.scale !== undefined);
		page.slots[row] = NO_SLOT;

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
			batch.attributes.data.copyWithin(
				attribute,
				lastAttribute,
				lastAttribute + INSTANCE_ATTRIBUTE_FLOATS
			);
			markInstanceRange(batch.positions, position, position + INSTANCE_POSITION_FLOATS);
			markInstanceRange(batch.attributes, attribute, attribute + INSTANCE_ATTRIBUTE_FLOATS);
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

	#removePage(entry: ScenePage): void {
		this.#removeRange(entry, 0, entry.count);
	}

	#removeRange(entry: ScenePage, start: number, end: number, order?: Uint32Array): void {
		const { slots, batches } = entry;

		for (let index = start; index < end; index++) {
			const row = order ? order[index] : index;

			if (slots[row] !== NO_SLOT) {
				this.#remove(batches[row]!, entry, row);
			}
		}
	}
}
