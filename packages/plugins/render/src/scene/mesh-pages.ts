import type { AssetStore } from '@dark-star/assets';
import { NIL_ID, type World } from '@dark-star/ecs';
import { ShadowCaster3, ShadowReceiver3 } from '@dark-star/graphics';
import { SpatialStatic, type FrustumPages3 } from '@dark-star/spatial';

import type { ClipStorage } from '../animation/animation-clips.resource';
import { modelAnimations } from '../animation/baked-bones';
import { prepareModel, type GraphicsBackend } from '../graphics/frame';
import {
	InstanceField,
	instanceLayouts,
	MIN_SLAB_INSTANCES,
	type InstanceLayout
} from '../graphics/instance-layout';
import { AlphaMode, type Bounds3, type ModelAsset } from '../model';
import type { ModelLods } from '../model-lods';
import type { MeshRows } from '../renderer.resource';

type Table = MeshRows['query']['tables'][number];
type Page = Table['pages'][number];
type Column = ArrayLike<number>;
type VectorColumns = { x: Column; y: Column; z: Column };

export const Change = {
	Membership: 1,
	Asset: 2,
	Position: 4,
	Rotation: 8,
	Scale: 16,
	Tint: 32,
	Layers: 64,
	Animation: 128
} as const;

/** Changes to the instance attribute stream, which uploads separately from positions. */
export const ALL_ATTRIBUTES = Change.Rotation | Change.Scale | Change.Tint | Change.Animation;

/** Worker-safe indices into the current set of drawable models. Zero means unavailable. */
export interface ModelSelection {
	readonly base: number;
	/** Use the base alone for screen size, even if an alternative has larger bounds. */
	readonly baseRadius: number;
	/** Shared local box for all available levels, including animated bounds. */
	readonly bounds: Bounds3;
	readonly radius: number;
	readonly projected: boolean;
	readonly alternatives: { model: number; threshold: number }[];
}

/** Shared across cameras. Only visibility, LOD choice and output slots depend on the view. */
export interface MeshPage {
	readonly tableId: number;
	readonly pageId: number;
	readonly capacity: number;
	readonly fixed: boolean;
	readonly casts?: boolean;
	readonly receives?: boolean;
	readonly ids: Column;
	readonly position: VectorColumns;
	readonly rotation?: VectorColumns & { w: Column };
	readonly scale?: VectorColumns;
	readonly tint?: { r: Column; g: Column; b: Column; a: Column };
	readonly layers?: Column;
	readonly animation?: NonNullable<ReturnType<MeshRows['getPage']>>[7];
	readonly revisions: Float64Array;
	readonly assets: Set<number>;
	/** Asset handle shared by every row, or -1 for a mixed page. */
	uniformAsset: number;
	readonly bounds: Float64Array;
	boundsDirty: boolean;
	maxRadius: number;
	count: number;
	dirty: number;
	seen: number;
}

const column = <T>(page: Page, index: number): T | undefined =>
	page.columns[index]?.getBatch(true) as T | undefined;

/**
 * Reads page revisions once per frame and resolves model readiness on main.
 * Only numeric selection records cross the worker boundary. Asset handles can
 * be sparse and several handles can refer to the same drawable model.
 */
export class MeshPages {
	/** Snapshot shared by incremental, compact and shadow extraction for this tick. */
	public clips?: ClipStorage;
	public now = 0;

	public readonly fixed = { pages: [] as MeshPage[], count: 0, changed: false };
	public readonly moving = { pages: [] as MeshPage[], count: 0, changed: false };
	public projected = false;
	public lod = false;
	public detailedCount = 0;
	public casters = 0;
	public fixedCastersChanged = false;
	public movingCastersChanged = false;
	public receivers = 0;
	public dirtyCount = 0;
	public readonly pages = new Map<Page, MeshPage>();
	public readonly models: ModelAsset[] = [];
	public selections: ModelSelection[] = [];
	public readonly layouts: InstanceLayout[] = [];
	public layoutRevision = 0;
	/** Index publication used to determine which mesh radii contribute to padding. */
	public coverageRevision?: number;
	public padding = 0;
	public count = 0;
	public scan = 0;

	readonly #layouts = new WeakMap<Table, number[]>();
	readonly #references = new Map<number, number>();
	readonly #scratch = new Set<number>();
	#revision = -1;
	#catalogDirty = false;
	#layoutsDirty = false;
	#shadowLayout = false;
	#coverage?: FrustumPages3;
	#backendRevision = 0;
	readonly #masks: number[] = [];
	readonly #layoutRows = new Uint32Array(instanceLayouts.length);

	public constructor(
		private readonly assets: AssetStore<ModelAsset>,
		private readonly registry: World['registry'],
		private readonly lods?: ModelLods,
		private readonly ready?: (model: ModelAsset) => boolean
	) {}

	/** A page can change membership without changing size, including a swap with the tail row. */
	public update(
		rows: MeshRows,
		modelsReady: boolean,
		backend?: GraphicsBackend,
		coverage?: FrustumPages3,
		shadows = false
	): void {
		const scan = ++this.scan;
		this.fixedCastersChanged = this.movingCastersChanged = false;
		if (shadows !== this.#shadowLayout) {
			this.#shadowLayout = shadows;
			this.#layoutsDirty = true;
		}
		let count = 0;
		let seen = 0;
		let changes = 0;
		for (const table of rows.query.tables) {
			let layout = this.#layouts.get(table);
			if (!layout) {
				layout = [0, ...rows.layout.map((id) => this.registry.getComponentColumnIndex(id, table.id))];
				this.#layouts.set(table, layout);
			}

			for (const page of table.pages) {
				if (!page?.count) {
					continue;
				}

				let entry = this.pages.get(page);
				if (!entry) {
					const tag = this.registry.getComponentId(SpatialStatic);
					const caster = this.registry.getComponentId(ShadowCaster3);
					const receiver = this.registry.getComponentId(ShadowReceiver3);
					entry = {
						tableId: table.id,
						pageId: page.id,
						capacity: table.pageCapacity,
						casts: caster !== NIL_ID && this.registry.hasComponentInTable(caster, table.id),
						receives: receiver !== NIL_ID && this.registry.hasComponentInTable(receiver, table.id),
						// A spatially stationary character can still animate and cast a moving shadow.
						fixed: layout[7] < 0 && tag !== NIL_ID && this.registry.hasComponentInTable(tag, table.id),
						ids: column<{ asset: Column }>(page, layout[1])!.asset,
						position: column<VectorColumns>(page, layout[2])!,
						rotation: column(page, layout[3]),
						scale: column(page, layout[4]),
						tint: column(page, layout[5]),
						layers: column<{ mask: Column }>(page, layout[6])?.mask,
						animation: column(page, layout[7]),
						revisions: new Float64Array(layout.length),
						assets: new Set(),
						uniformAsset: -1,
						bounds: new Float64Array(6),
						boundsDirty: true,
						maxRadius: 0,
						count: 0,
						dirty: 0,
						seen: 0
					};
					this.pages.set(page, entry);
				}

				let dirty = entry.count === page.count ? 0 : Change.Membership;
				for (let i = 0; i < layout.length; i++) {
					if (layout[i] >= 0) {
						const stamp = page.getChangeRevision(layout[i]);
						if (entry.revisions[i] !== stamp) {
							entry.revisions[i] = stamp;
							dirty |= 1 << i;
						}
					}
				}
				if (entry.animation) {
					dirty |= Change.Animation;
				}

				changes |= dirty;
				entry.dirty = dirty;
				entry.count = page.count;
				entry.seen = scan;
				count += page.count;
				seen++;
				if (dirty & (Change.Asset | Change.Membership)) {
					this.#trackAssets(entry);
				}
			}
		}

		if (seen !== this.pages.size) {
			changes |= Change.Membership;
			for (const [page, entry] of this.pages) {
				if (entry.seen !== scan) {
					if (entry.casts) {
						this.fixedCastersChanged ||= entry.fixed;
						this.movingCastersChanged ||= !entry.fixed;
					}
					entry.count = 0;
					this.#trackAssets(entry);
					this.pages.delete(page);
				}
			}
		}

		const refresh = (this.#catalogDirty || this.#revision !== this.assets.revision || modelsReady)
			&& this.#resolveModels();
		let layoutChanged = false;
		const revision = backend?.layoutRevision ?? 0;
		if (refresh || this.#layoutsDirty || revision !== this.#backendRevision) {
			this.#backendRevision = revision;
			layoutChanged = this.#resolveLayouts(backend);
		}
		const { fixed, moving } = this;

		// Camera movement changes hits, but the same index publication still covers
		// the same pages. Reuse layer lists, caster counts and mesh padding together.
		if (
			!changes && !refresh && !layoutChanged &&
			this.#coverage === coverage && this.coverageRevision === coverage?.revision
		) {
			fixed.changed = moving.changed = false;
			this.dirtyCount = 0;
			return;
		}

		this.#coverage = coverage;
		this.coverageRevision = coverage?.revision;
		const oldFixed = fixed.count;
		const oldMoving = moving.count;
		fixed.count = moving.count = 0;
		fixed.pages.length = moving.pages.length = 0;
		fixed.changed = moving.changed = refresh || layoutChanged;
		let padding = 0;
		this.casters = this.receivers = 0;
		let detailed = 0;
		let dirty = 0;
		for (const page of this.pages.values()) {
			if (refresh) {
				page.dirty |= Change.Asset;
			}
			if (page.dirty & (Change.Membership | Change.Asset | Change.Scale)) {
				this.#measure(page);
			}
			page.boundsDirty ||= !!(page.dirty & (Change.Position | Change.Membership));
			if (page.casts) {
				this.casters += page.count;
				if (page.dirty) {
					this.fixedCastersChanged ||= page.fixed;
					this.movingCastersChanged ||= !page.fixed;
				}
			}
			if (page.receives) {
				this.receivers += page.count;
			}
			if (page.scale || page.rotation || page.tint || page.animation) {
				detailed += page.count;
			}
			const layer = page.fixed ? fixed : moving;
			layer.pages.push(page);
			layer.count += page.count;
			if (page.dirty) {
				layer.changed = true;
				dirty += page.count;
			}

			// Only indexed pages can benefit from expanding the next query. Check
			// coverage with zero padding so misses and newly enlarged meshes count.
			if (
				page.maxRadius > padding &&
				(!coverage || coverage.findPage(page.tableId, page.pageId, page.count, page.revisions[0]) !== undefined)
			) {
				padding = page.maxRadius;
			}
		}
		fixed.changed ||= oldFixed !== fixed.count;
		moving.changed ||= oldMoving !== moving.count;
		this.padding = padding;
		this.detailedCount = detailed;
		this.dirtyCount = dirty;
		this.count = count;
	}

	#trackAssets(page: MeshPage): void {
		const ids = this.#scratch;
		ids.clear();
		// ECS pages often contain a single mesh. Record each run once even if
		// row swaps or spawns invalidate the page's membership every frame.
		let previous = -1;
		for (let row = 0; row < page.count; row++) {
			const id = page.ids[row];
			if (previous !== id) {
				ids.add(id);
				previous = id;
			}
		}
		page.uniformAsset = ids.size === 1 ? previous : -1;
		for (const id of page.assets) {
			if (!ids.has(id)) {
				const remaining = this.#references.get(id)! - 1;
				if (remaining > 0) {
					this.#references.set(id, remaining);
				} else {
					this.#references.delete(id);
					this.#catalogDirty = true;
				}
				this.#layoutsDirty = true;
				page.assets.delete(id);
			}
		}
		for (const id of ids) {
			if (!page.assets.has(id)) {
				const count = this.#references.get(id) ?? 0;
				this.#catalogDirty ||= count === 0;
				this.#references.set(id, count + 1);
				this.#layoutsDirty = true;
				page.assets.add(id);
			}
		}
	}

	/**
	 * A model can occur in several archetypes, as a LOD, or under multiple asset IDs.
	 * Union their fields so a camera change never changes the packed vertex format.
	 * Revisit page asset sets only when references or model readiness change.
	 */
	#resolveLayouts(backend?: GraphicsBackend): boolean {
		this.#layoutsDirty = false;
		const masks = this.#masks;
		masks.length = this.models.length;
		masks.fill(0);
		const rows = this.#layoutRows;
		rows.fill(0);
		let union = 0;
		let detailed = 0;
		for (const page of this.pages.values()) {
			const fields = (page.rotation ? InstanceField.Rotation : 0) |
				(page.scale ? InstanceField.Scale : 0) |
				(page.tint ? InstanceField.Tint : 0) |
				(this.#shadowLayout && page.receives ? InstanceField.Receiver : 0);
			if (!fields) {
				continue;
			}
			union |= fields;
			rows[fields] += page.count;
			detailed += page.count;
			for (const id of page.assets) {
				const selection = this.selections[id];
				if (selection) {
					masks[selection.base - 1] |= fields;
					for (const level of selection.alternatives) {
						masks[level.model - 1] |= fields;
					}
				}
			}
		}

		// Avoid separate upload buffers for a handful of simpler meshes when a
		// populated format already covers all their fields. Position-only models
		// always keep their separate fast path.
		const combine = !(union & InstanceField.Receiver) && rows[union] >= MIN_SLAB_INSTANCES && detailed - rows[union] < MIN_SLAB_INSTANCES;
		let changed = false;
		this.layouts.length = masks.length;
		for (let i = 0; i < masks.length; i++) {
			const model = this.models[i];
			let mask = combine && masks[i] ? union : masks[i];
			if (modelAnimations.has(model)) {
				mask |= InstanceField.Animation;
			}

			if (mask & InstanceField.Tint && prepareModel(model).primitives.some(
				({ material }) => material.alphaMode !== AlphaMode.Opaque
			)) {
				mask |= InstanceField.Alpha;
			}
			const preferred = instanceLayouts[mask];
			const layout = backend?.instanceLayout?.(model, preferred) ?? preferred;
			changed ||= this.layouts[i] !== layout;
			this.layouts[i] = layout;
		}
		if (changed) {
			this.layoutRevision++;
		}
		return changed;
	}

	/** Choose the first ready level as the base while higher-detail assets are loading. */
	#resolveModels(): boolean {
		let changed = this.#catalogDirty;
		const previous = this.models.slice();
		const indices = new Map<ModelAsset, number>();
		const selections: ModelSelection[] = [];
		this.models.length = 0;
		this.projected = false;
		this.lod = false;
		const resolve = (asset: number | ModelAsset) => {
			const model = typeof asset === 'number' ? this.assets.get(asset) : asset;
			if (!model || (this.ready && !this.ready(model)) || !prepareModel(model).primitives.length) {
				return 0;
			}
			let index = indices.get(model);
			if (!index) {
				index = this.models.push(model);
				indices.set(model, index);
			}
			return index;
		};

		for (const id of this.#references.keys()) {
			const config = this.lods?.get(id);
			const source = this.assets.get(id);
			const animation = source && modelAnimations.get(source);
			let base = resolve(id);
			const prepared = base ? prepareModel(this.models[base - 1]) : undefined;
			let bounds = prepared?.bounds;
			let baseRadius = prepared?.radius ?? 0;
			let radius = baseRadius;
			const alternatives: ModelSelection['alternatives'] = [];
			for (const level of config?.levels ?? []) {
				// Only generated levels share the source's frame addresses. A separate
				// animated asset has its own palette layout, even with the same rig.
				const alternative = typeof level.asset === 'number' ? this.assets.get(level.asset) : level.asset;
				const atlas = alternative && modelAnimations.get(alternative);
				if (atlas && atlas !== animation) {
					continue;
				}

				const model = resolve(level.asset);
				if (!model) {
					continue;
				}
				const { radius: levelRadius, bounds: box } = prepareModel(this.models[model - 1]);
				bounds = bounds ? encloseLevels(bounds, box) : box;
				if (base) {
					alternatives.push({ model, threshold: level.threshold });
				} else {
					base = model;
					baseRadius = levelRadius;
				}
				radius = Math.max(radius, levelRadius);
			}
			const old = this.selections[id];
			changed ||= (old?.base ?? 0) !== base || (old?.alternatives.length ?? 0) !== alternatives.length ||
				alternatives.some((level, i) => old.alternatives[i].model !== level.model ||
					old.alternatives[i].threshold !== level.threshold);
			if (base && bounds) {
				const projected = !!config?.projected && alternatives.length > 0;
				this.projected ||= projected;
				this.lod ||= alternatives.length > 0;
				selections[id] = { base, bounds, radius, baseRadius, alternatives, projected };
			}
		}
		changed ||= this.models.some((model, i) => previous[i] !== model);
		if (changed) {
			this.selections = selections;
		}
		this.#revision = this.assets.revision;
		this.#catalogDirty = false;
		return changed;
	}

	/** A single conservative radius covers every camera's possible LOD choice. */
	#measure(page: MeshPage): void {
		const { scale, ids, count } = page;
		const selections = this.selections;
		let radius = 0;
		const length = !scale && page.uniformAsset >= 0 ? 1 : count;
		for (let row = 0; row < length; row++) {
			const model = selections[ids[row]];
			if (model) {
				const scaled = scale
					? model.radius * Math.max(Math.abs(scale.x[row]), Math.abs(scale.y[row]), Math.abs(scale.z[row]))
					: model.radius;
				radius = Math.max(radius, scaled);
			}
		}
		page.boundsDirty ||= radius !== page.maxRadius;
		page.maxRadius = radius;
	}
}

/** Combine ready LODs once on the main thread, keeping each source model immutable. */
const encloseLevels = (a: Bounds3, b: Bounds3): Bounds3 => ({
	min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
	max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])]
});
