import type { AssetId, AssetManager, AssetStore } from '@dark-star/assets';
import { assert, Entity, query, read, type EntityId, type ParametersOf, type World } from '@dark-star/ecs';
import {
	ActiveCamera,
	Animation,
	CameraViewport,
	Hidden,
	Mesh,
	OrthographicCamera3,
	PerspectiveCamera3,
	RenderLayers,
	Tint
} from '@dark-star/graphics';
import type { FrustumQueryBatch3, FrustumView3 } from '@dark-star/spatial';
import { Position3, Rotation3, Scale3 } from '@dark-star/transforms3';

import { ClipLibrary, type AnimationClipLibrary } from './animation/animation-clips.resource';
import type { Frame } from './graphics/frame';
import { ModelUploads } from './graphics/model-uploads';
import { createWebGl2 } from './graphics/webgl2/backend';
import { createWebGpu } from './graphics/webgpu/backend';
import { registerRenderAssets } from './loaders/render-assets';
import type { ModelAsset } from './model';
import type { ModelLods } from './model-lods';
import { RenderBackend, type RenderOptions } from './render-options';
import { DirectionalShadows, type ShadowSettings } from './shadows/directional-shadows';
import { ParticleRuntime } from './particles/runtime';
import { CameraView } from './scene/camera-view';
import { SceneEnvironment, type EnvironmentAccess, type EnvironmentRows } from './scene/environment';
import type { InstanceExtraction } from './scene/instance-extraction';
import { SceneLights, type DirectionalRows, type LocalRows } from './scene/lights';
import { MeshPages } from './scene/mesh-pages';
import { SceneBatches } from './scene/scene-batches';
import { SpriteBatches, type SpriteCameraRows, type SpriteRows } from './scene/sprite-batches';

/** @internal */
export const cameras = query()
	.with(ActiveCamera, Position3, Rotation3)
	.withAny(PerspectiveCamera3, OrthographicCamera3, RenderLayers, CameraViewport)
	.select(
		Entity,
		read(Position3),
		read(Rotation3),
		read(PerspectiveCamera3),
		read(OrthographicCamera3),
		read(RenderLayers),
		read(CameraViewport)
	);

/** @internal */
export const meshes = query()
	.with(Mesh, Position3)
	.without(Hidden)
	.withAny(Position3, Rotation3, Scale3, Tint, RenderLayers, Animation)
	.select(
		read(Mesh),
		read(Position3),
		read(Rotation3),
		read(Scale3),
		read(Tint),
		read(RenderLayers),
		read(Animation)
	);

type Rows<T> = ParametersOf<[T]>[0];

export type CameraPage = Rows<typeof cameras> extends Iterable<infer T> ? T : never;

interface CameraFrame extends Frame {
	readonly sprites: SpriteBatches;
	width: number;
	height: number;
	fullscreen: boolean;
	readonly views: CameraView[];
}

export type MeshRows = Rows<typeof meshes>;

/** @internal Owns presentation and all GPU resources created for a world. */
export class Renderer implements Disposable {
	/**
	 * @internal
	 *
	 * Tracks emitters and live particle pages for this world. Each camera
	 * draws from the same simulation state and computes its own visibility.
	 */
	public readonly particles: ParticleRuntime;
	public readonly world: World;

	public cpuMilliseconds = 0;

	readonly #options: RenderOptions;
	readonly #models: AssetStore<ModelAsset>;
	readonly #lods: ModelLods;
	readonly #pages: MeshPages;
	readonly #canvas: HTMLCanvasElement | undefined;
	readonly #opaqueDepthOrder: boolean;
	readonly #cameras = new Map<EntityId, CameraView>();
	readonly #frame: CameraFrame;
	#cameraScan = 0;

	readonly #lights = new SceneLights();
	readonly #environment: SceneEnvironment;
	readonly #queries: FrustumView3[] = [];
	readonly #modelReady = (model: ModelAsset) => this.#uploads?.ready(model) === true;

	#started = 0;
	#uploads?: ModelUploads;

	public constructor(
		assets: AssetManager,
		options: RenderOptions,
		world: World,
		clips: AnimationClipLibrary
	) {
		this.world = world;
		this.#options = options;
		this.#canvas = options.canvas;
		this.#opaqueDepthOrder = options.opaqueDepthOrder ?? false;

		const { models, lods, sprites, spriteClips, skies, particles } = registerRenderAssets(
			assets,
			(model) => this.#release(model),
			() => this.#uploads?.backend.supportsBlockTextures === true,
			{
				lods: options.lods,
				clips,
				releaseTexture: (texture) => this.#uploads?.backend.releaseSpriteTexture?.(texture),
				releaseSky: (sky) => this.#uploads?.backend.releaseSky?.(sky)
			}
		);

		this.#environment = new SceneEnvironment(skies);
		this.particles = new ParticleRuntime(particles);
		this.#frame = {
			particles: this.particles,
			width: 0,
			height: 0,
			fullscreen: false,
			views: [],
			sprites: new SpriteBatches(sprites, spriteClips)
		};
		this.#models = models;
		this.#lods = lods;
		this.#pages = new MeshPages(models, world.registry, lods, this.#modelReady);
	}

	/** Most recent completed shadow pass, in milliseconds, when GPU timers are available. */
	public get shadowGpuMilliseconds(): number | undefined {
		return this.#uploads?.backend.shadowGpuMilliseconds;
	}

	/** Most recent completed draw pass, in milliseconds, when GPU timers are available. */
	public get gpuMilliseconds(): number | undefined {
		return this.#uploads?.backend.gpuMilliseconds;
	}

	/** Number of occupied slots across all views, including cohorts awaiting retirement. */
	public get particleCount(): number {
		return this.particles.count;
	}

	/** Acquires graphics resources after the main world creates its resources. */
	public async init(): Promise<void> {
		const canvas = this.#canvas;
		const options = this.#options;

		if (canvas === undefined) {
			return;
		}

		this.world.revisions.enable();

		if (options.backend !== RenderBackend.WebGL2) {
			const backend = await createWebGpu(canvas, options);

			if (backend !== undefined) {
				this.#uploads = new ModelUploads(backend);
				return;
			}

			assert(
				options.backend !== RenderBackend.WebGPU,
				'WebGPU is unavailable for this canvas'
			);
		}

		this.#uploads = new ModelUploads(createWebGl2(canvas, options));
	}

	/** Capture the active cameras in the same order used for visibility and drawing. */
	public prepare(
		cameraRows: Rows<typeof cameras>,
		regions: EnvironmentRows,
		effects: EnvironmentAccess,
		directions: DirectionalRows,
		local: LocalRows,
		settings: ShadowSettings,
		spatialRevision?: number
	): readonly FrustumView3[] {
		this.cpuMilliseconds = 0;
		this.#started = performance.now();
		const uploads = this.#uploads;
		const canvas = this.#canvas;
		const frame = this.#frame;
		const { views } = frame;
		views.length = 0;
		this.#queries.length = 0;

		if (!uploads || !canvas || canvas.width === 0 || canvas.height === 0) {
			frame.width = frame.height = 0;
			return views;
		}

		const { width, height } = canvas;
		frame.width = width;
		frame.height = height;
		const scan = ++this.#cameraScan;

		for (const page of cameraRows) {
			const [count, entities, , , lens, ortho, , viewport] = page;
			if (!lens && !ortho) {
				continue;
			}

			for (let row = 0; row < count; row++) {
				let x = 0;
				let y = 0;
				let viewWidth = width;
				let viewHeight = height;
				if (viewport) {
					const left = viewport.x[row];
					const top = viewport.y[row];
					const w = viewport.width[row];
					const h = viewport.height[row];
					if (!Number.isFinite(left + top + w + h) || w <= 0 || h <= 0) {
						continue;
					}
					// Round the edges so adjacent rectangles share a pixel boundary.
					x = Math.max(0, Math.round(left * width));
					y = Math.max(0, Math.round(top * height));
					viewWidth = Math.min(width, Math.round((left + w) * width)) - x;
					viewHeight = Math.min(height, Math.round((top + h) * height)) - y;
					if (viewWidth <= 0 || viewHeight <= 0) {
						continue;
					}
				}

				const entity = entities[row];
				let view = this.#cameras.get(entity);
				if (!view) {
					const scene = new SceneBatches(this.#pages, this.world.threads.ecsCount < 2);
					view = new CameraView(entity, scene, this.#opaqueDepthOrder);
					this.#cameras.set(entity, view);
				}

				view.x = x;
				view.y = y;
				view.width = viewWidth;
				view.height = viewHeight;
				view.order = viewport?.order[row] ?? 0;
				view.updateCamera(page, row);
				this.#environment.update(view, regions, effects);
				view.seen = scan;
				views.push(view);
			}
		}

		if (this.#cameras.size !== views.length) {
			for (const [entity, view] of this.#cameras) {
				if (view.seen !== scan) {
					uploads.backend.releaseView(view);
					view.scene.clear();
					this.#cameras.delete(entity);
				}
			}
		}

		if (views.length > 1) {
			views.sort((a, b) => a.order - b.order || Number(a.entity - b.entity));
		}

		const lights = this.#lights;
		const queries = this.#queries;
		const stableIndex = spatialRevision !== undefined && spatialRevision === this.#pages.coverageRevision;
		queries.length = views.length;
		for (let i = 0; i < views.length; i++) {
			const view = views[i];
			queries[i] = stableIndex ? view.spatialQuery() : view;
			lights.update(view, directions, local);
			if (lights.casts && settings.enabled && settings.distance > view.near &&
				settings.distance > 0 && settings.mapSize && settings.cascades) {
				view.shadows ??= new DirectionalShadows();
				view.shadows.prepare(
					view, lights.directions, lights.sun, settings, queries, uploads.backend.maxShadowMapSize
				);
			} else {
				view.shadows = undefined;
			}
		}

		return queries;
	}

	/** Consume the prepared camera snapshot and any completed per-view page results. */
	public extract(
		extraction: InstanceExtraction,
		meshRows: Rows<typeof meshes>,
		clips: AnimationClipLibrary,
		now: number,
		visibility?: FrustumQueryBatch3
	): void {
		const uploads = this.#uploads;
		const frame = this.#frame;
		const { views } = frame;
		if (!uploads || views.length === 0) {
			extraction.reset();
			return;
		}

		const modelsReady = uploads.advance();
		this.#pages.clips = ClipLibrary.storage(clips);
		this.#pages.now = now;

		// All cameras query the same index and category mask. Page coverage
		// includes misses, so one completed view suffices for the next frame.
		this.#pages.update(
			meshRows, modelsReady, uploads.backend, visibility?.result(0), this.#queries.length > views.length
		);
		extraction.prepare(this.#pages, meshRows, views, this.world.threads.ecsCount, visibility);

		for (let index = 0; index < views.length; index++) {
			const view = views[index];
			view.clearRegion = false;
			for (let earlier = 0; earlier < index; earlier++) {
				const previous = views[earlier];
				if (
					view.x < previous.x + previous.width &&
					previous.x < view.x + view.width &&
					view.y < previous.y + previous.height &&
					previous.y < view.y + view.height
				) {
					view.clearRegion = true;
					break;
				}
			}
			view.shadows?.collect(this.#pages, view, visibility);
			view.prepareScene(visibility?.result(index), !!extraction.layers);
		}
	}

	/** Publish completed instance ranges, sort visible primitives and submit the frame. */
	public draw(
		extraction: InstanceExtraction,
		cameras: SpriteCameraRows,
		rows: SpriteRows,
		now: number
	): void {
		const frame = this.#frame;
		const { views, width, height, sprites } = frame;
		if (!this.#uploads || !width || !height) {
			return;
		}

		const hasSpriteViews = sprites.collect(cameras, rows, width, height, now);
		if (!hasSpriteViews && !views.length && !this.particles.pages.length) {
			return;
		}

		const { backend } = this.#uploads;
		for (let i = 0; i < views.length; i++) {
			views[i].finishScene(backend.needsInstanceCapacityHint === true, extraction.layers, i);
		}

		const first = views[0];
		frame.fullscreen =
			views.length === 1 &&
			first.x === 0 &&
			first.y === 0 &&
			first.width === width &&
			first.height === height;
		if (backend.draw(frame)) {
			for (const view of views) {
				view.scene.finishUploads();
			}
		}
		this.cpuMilliseconds = performance.now() - this.#started;
	}

	/** Count the asset's batches, including generated levels that share its ID. */
	public countInstances(asset: AssetId): number {
		const model = this.#models.get(asset);
		const levels = this.#lods.get(asset)?.levels;
		let count = this.#frame.sprites.countInstances(asset);
		for (const view of this.#frame.views) {
			for (const batch of view.batches) {
				if (batch.model === model) {
					count += batch.count;
				} else if (levels) {
					for (const level of levels) {
						if (level.asset === batch.model) {
							count += batch.count;
							break;
						}
					}
				}
			}
		}

		return count;
	}

	public [Symbol.dispose](): void {
		const uploads = this.#uploads;
		this.#uploads = undefined;
		for (const view of this.#cameras.values()) {
			view.scene.clear();
		}
		this.#cameras.clear();
		this.#frame.views.length = 0;
		this.particles[Symbol.dispose]();
		this.#queries.length = 0;
		uploads?.clear();
		uploads?.backend[Symbol.dispose]();
	}

	#release(model: ModelAsset): void {
		for (const view of this.#cameras.values()) {
			view.shadows?.release(model);
			view.release(model);
		}
		this.#uploads?.release(model);
	}
}
