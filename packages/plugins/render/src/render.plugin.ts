import type { AssetId } from '@dark-star/assets';
import { Assets } from '@dark-star/assets/ecs';
import {
	plugin,
	read,
	resource,
	system,
	Time,
	World,
	write,
	type Plugin,
	type System
} from '@dark-star/ecs';
import {
	DirectionalParticleBurst2,
	DirectionalParticleBurst3,
	ParticleBurst2,
	ParticleBurst3
} from '@dark-star/graphics';
import { FrustumQueryBatch3 } from '@dark-star/spatial';
import { Position2, Rotation2, Scale2 } from '@dark-star/transforms2';
import { Position3, Rotation3, Scale3 } from '@dark-star/transforms3';

import { AnimationClips, ClipLibrary } from './animation/animation-clips.resource';
import { updateAnimations } from './animation/update-animations.system';
import { updateCameras } from './camera/update-cameras.system';
import { emitters2, emitters3, hiddenEmitters } from './particles/runtime';
import { defaultParticleSettings, ParticleSettings } from './particles/settings';
import type { RenderOptions } from './render-options';
import { RenderPhase } from './render.phase';
import { cameras, meshes, Renderer } from './renderer.resource';
import { environmentAccess, environments } from './scene/environment';
import { InstanceExtraction } from './scene/instance-extraction';
import { directionalLights, localLights } from './scene/lights';
import { spriteCameras, sprites } from './scene/sprite-batches';
import { ShadowQuality, ShadowSettings3 } from './shadow-settings3.singleton';

/** Read-only counters for one world's renderer. */
export interface RenderStats {
	/**
	 * Particle and trail slots currently reserved across all cameras.
	 *
	 * @remarks
	 * A particle can stop drawing before its slot is reclaimed. Particles born
	 * together keep their slots until the longest possible lifetime has elapsed.
	 */
	readonly particleCount: number;

	/** Wall time in milliseconds from camera preparation through draw submission, including worker waits. */
	readonly cpuMilliseconds: number;

	/** Latest completed GPU render pass sample, or undefined until a supported query completes. */
	readonly gpuMilliseconds?: number;

	/** GPU time for directional shadow depth passes, zero when reused and undefined when unavailable. */
	readonly shadowGpuMilliseconds?: number;

	/** Counts visible instances of a sprite or model across views, after LOD selection. */
	countInstances(asset: AssetId): number;
}

/** A renderer installation with ordering points and per-world presentation counters. */
export interface RenderPlugin extends Plugin {
	/** Snapshots cameras before visibility and extraction. Order pose consumers before this system. */
	readonly prepare: System;

	/** Read on the main thread after the world is built. The same object updates each frame. */
	stats(world: World): RenderStats;
}

/**
 * Creates the native renderer for a world.
 *
 * @remarks
 * Registers all rendering systems in {@link RenderPhase} under `PostTick`.
 * {@link updateCameras} and {@link updateAnimations} run before visibility,
 * instance extraction and drawing. The plugin also registers {@link AnimationClips}
 * and the {@link ShadowSettings3} singleton with {@link ShadowQuality.Medium}. Add
 * `AssetsPlugin`, the relevant transform plugin and `Graphics` to the world before
 * adding `Render`. Tag camera entities with `ActiveCamera` and use
 * `CameraViewport` to place their views on the canvas. Assign a registered model
 * ID to `Mesh.asset`. The entity begins drawing once the model is decoded and its
 * graphics resources are ready.
 *
 * A camera with `ActiveCamera`, `OrthographicCamera2` and `Position2` draws
 * entities with `Sprite2` and `Position2`. Set `Sprite2.asset` to the ID of
 * a sprite asset. Sprites composite after the 3D views in ascending draw order.
 *
 * The main-world bootstrap supplies the canvas. A worker can install the
 * same plugin configuration with the canvas omitted.
 *
 * Pass an index registered with `Spatial3` to share visibility queries across
 * cameras and gameplay. After publication the main thread snapshots all cameras,
 * workers query eligible grid ranges, and the draw system consumes the results
 * in viewport order. Without an index the renderer culls meshes directly.
 *
 * Each camera selects up to eight directional lights and the nearest 64 point
 * lights and spotlights whose ranges intersect its frustum. A light with
 * `RenderLayers` contributes only to cameras with an overlapping layer mask.
 * The first active directional light with `LightShadow3` casts shadows.
 * Add `ShadowCaster3` to meshes that block it and `ShadowReceiver3` to surfaces
 * that receive its shadows. Other lights still illuminate these surfaces.
 * Each camera queries its own light frustums, including off-screen casters.
 * Order changes to light transforms and shadow quality before `prepare`.
 *
 * A `Skybox3` displays a panorama or cubemap behind opaque geometry. Attach it
 * to a camera for a private background, or use `Environment3` to blend skies
 * as cameras move between regions. The clear color fills uncovered directions.
 *
 * Both backends resolve sky, ambient light and atmospheric fog for each active camera
 * during `prepare`. Order weather systems before this point. Register `Geometry3`
 * when using regional environments or bounded fog. Their shapes are independent
 * of the optional mesh visibility index.
 *
 * The renderer shares mesh bounds across cameras. Fixed cameras can update
 * persistent slots when only a few mesh pages change over successive frames.
 * For larger updates, workers can pack instances directly into disjoint
 * ranges of the CPU upload buffers before the main thread submits draws.
 * Unchanged stationary meshes retain their slots at the start of each model
 * batch, so moving instances can be uploaded independently.
 *
 * @param options - Output canvas, graphics settings, spatial index and model LODs.
 * @returns A plugin descriptor that initializes the renderer during world build.
 */
export const Render = (options: RenderOptions = {}): RenderPlugin => {
	const { spatial, ...surface } = options;
	const renderer = resource(
		[Assets, World, AnimationClips],
		(assets, world, clips) => new Renderer(assets, surface, world, clips)
	);

	const extraction = resource(() => new InstanceExtraction(), { mainThreadOnly: false });
	const partitions = extraction.partition((work) => work);

	const visibility =
		spatial && resource(() => new FrustumQueryBatch3(), { mainThreadOnly: false });
	const instanceMetadata = {
		name: '@dark-star/render/prepareInstances',
		displayName: 'Prepare Instances',
		description: 'Resolves mesh pages and prepares per-camera selection ranges.'
	};

	const prepare =
		spatial && visibility
			? system(
					[
						write(renderer),
						read(Assets),
						cameras,
						environments,
						environmentAccess,
						directionalLights,
						localLights,
						read(ShadowSettings3),
						read(spatial),
						write(visibility)
					],
					(renderer, _assets, cameras, regions, effects, directions, local, settings, index, batch) => {
						const queries = renderer.prepare(
							cameras, regions, effects, directions, local, settings, index.revision
						);
						batch.prepare(index, queries);
					}
				)
					.forceOnMainThread()
					.after(updateCameras, updateAnimations, spatial.rebuild)
					.meta({
						name: '@dark-star/render/prepareVisibility',
						displayName: 'Prepare Visibility',
						description:
							'Snapshots active camera frustums and prepares their visibility queries.'
					})
			: system(
					[
						write(renderer),
						read(Assets),
						cameras,
						environments,
						environmentAccess,
						meshes,
						directionalLights,
						localLights,
						read(ShadowSettings3),
						write(extraction),
						read(AnimationClips),
						read(Time)
					],
					(renderer, _assets, cameras, regions, effects, meshes, directions, local, settings, work, clips, time) => {
						renderer.prepare(cameras, regions, effects, directions, local, settings);
						renderer.extract(work, meshes, clips, time.elapsedSeconds);
					}
				)
					.forceOnMainThread()
					.after(updateCameras, updateAnimations)
					.meta(instanceMetadata);

	const descriptor = plugin((builder) => {
		// Both sets of query terms must resolve even in a purely 2D or 3D world.
		// Registering a descriptor twice is idempotent and adds no entity columns.
		builder
			.registerComponent(Position2)
			.registerComponent(Rotation2)
			.registerComponent(Scale2)
			.registerComponent(Position3)
			.registerComponent(Rotation3)
			.registerComponent(Scale3)
			.registerComponent(ShadowSettings3, ShadowQuality.Medium)
			.registerComponent(ParticleSettings, defaultParticleSettings)
			.registerResource(AnimationClips)
			.registerResource(renderer)
			.registerResource(extraction)
			.registerSystem(updateAnimations, RenderPhase)
			.registerSystem(updateCameras, RenderPhase)
			.registerSystem(prepare, RenderPhase);

		let instances: System = prepare;
		if (spatial && visibility) {
			const ranges = visibility.partition((batch) => batch.partitions);
			const query = system([write(ranges), read(spatial)], (range, index) => {
				range.query(index);
			})
				.parallel()
				.after(prepare)
				.meta({
					name: '@dark-star/render/queryVisibility',
					displayName: 'Query Visibility',
					description: 'Tests independent spatial partitions against camera frustums.'
				});

			instances = system(
				[
					write(renderer),
					read(Assets),
					meshes,
					write(visibility),
					read(spatial),
					write(extraction),
					read(AnimationClips),
					read(Time)
				],
				(renderer, _assets, meshes, batch, _index, work, clips, time) => {
					batch.finish();
					renderer.extract(work, meshes, clips, time.elapsedSeconds, batch);
				}
			)
				.forceOnMainThread()
				.after(query)
				.meta(instanceMetadata);

			builder
				.registerResource(visibility)
				.registerSystem(query, RenderPhase)
				.registerSystem(instances, RenderPhase);
		}

		const count = system([write(partitions), meshes], (part, rows) => {
			part.count(rows);
		})
			.parallel()
			.after(instances)
			.meta({
				name: '@dark-star/render/countInstances',
				displayName: 'Count Instances',
				description:
					'Selects visible models and counts instances in independent page ranges.'
			});

		const prefix = system([write(extraction)], (work) => {
			work.prefix();
		})
			.forceOnMainThread()
			.after(count)
			.meta({
				name: '@dark-star/render/assignInstanceRanges',
				displayName: 'Assign Instance Ranges',
				description: 'Assigns disjoint output ranges to each model and partition.'
			});

		const pack = system(
			[write(partitions), meshes, read(AnimationClips), read(Time)],
			(part, rows, clips, time) => {
				part.pack(rows, ClipLibrary.storage(clips), time.elapsedSeconds);
			}
		)
			.parallel()
			.after(prefix)
			.meta({
				name: '@dark-star/render/packInstances',
				displayName: 'Pack Instances',
				description: 'Packs visible transforms, tints and animation frames into model order.'
			});

		const draw = system(
			[
				write(renderer),
				read(Assets),
				read(extraction),
				spriteCameras,
				sprites,
				read(Time),
				read(ParticleSettings),
				emitters2,
				emitters3,
				hiddenEmitters,
				write(ParticleBurst2),
				write(ParticleBurst3),
				write(DirectionalParticleBurst2),
				write(DirectionalParticleBurst3)
			],
			(
				renderer,
				_assets,
				work,
				cameras,
				rows,
				time,
				settings,
				flat,
				spatial,
				hidden,
				bursts2,
				bursts3,
				directional2,
				directional3
			) => {
				renderer.particles.update(
					time.elapsedSeconds,
					time.deltaSeconds,
					settings,
					flat,
					spatial,
					hidden,
					bursts2,
					bursts3,
					directional2,
					directional3
				);

				renderer.draw(work, cameras, rows, time.elapsedSeconds);
			}
		)
			.forceOnMainThread()
			.after(pack)
			.meta({
				name: '@dark-star/render/draw',
				displayName: 'Draw',
				description: 'Publishes instance ranges and submits graphics batches.'
			});

		builder
			.registerSystem(count, RenderPhase)
			.registerSystem(prefix, RenderPhase)
			.registerSystem(pack, RenderPhase)
			.registerSystem(draw, RenderPhase);
	}).meta({
		name: '@dark-star/render/Render',
		displayName: 'Render',
		description: 'Installs the native WebGPU and WebGL2 renderer.'
	});

	return Object.assign(descriptor, {
		prepare,
		stats: (world: World): RenderStats => world.resources.get(renderer)
	});
};
