import type { AssetId } from '@dark-star/assets';
import { Assets } from '@dark-star/assets/ecs';
import {
	plugin,
	read,
	resource,
	system,
	World,
	write,
	type Plugin,
	type System
} from '@dark-star/ecs';
import { FrustumQueryBatch3 } from '@dark-star/spatial';

import { createCameraSystem } from './camera/update-cameras.system';
import type { RenderOptions } from './render-options';
import { cameras, meshes, Renderer } from './renderer.resource';
import { environmentAccess, environments } from './scene/environment';
import { InstanceExtraction } from './scene/instance-extraction';
import { directionalLights, localLights } from './scene/lights';
import { ShadowQuality, ShadowSettings3 } from './shadow-settings3.singleton';

/** Read-only counters for one world's renderer. */
export interface RenderStats {
	/** Wall time in milliseconds from camera preparation through draw submission, including worker waits. */
	readonly cpuMilliseconds: number;
	/** Latest completed GPU render pass sample, or undefined until a supported query completes. */
	readonly gpuMilliseconds?: number;
	/** GPU time for directional shadow depth passes, zero when reused and undefined when unavailable. */
	readonly shadowGpuMilliseconds?: number;
	/** Count the given model's visible instances across views, after LOD selection. */
	countInstances(asset: AssetId): number;
}

/** A renderer installation with ordering points and per-world presentation counters. */
export interface RenderPlugin extends Plugin {
	/** Writes camera transforms after the systems supplied in RenderOptions.after. */
	readonly updateCameras: System;
	/** Snapshots cameras before visibility and extraction. Order pose consumers before this system. */
	readonly prepare: System;

	/** Read on the main thread after the world is built. The same object updates each frame. */
	stats(world: World): RenderStats;
}

/**
 * Creates the native renderer for a world.
 *
 * @remarks
 * Registers camera controllers, the renderer, visibility and instance extraction systems,
 * and the {@link ShadowSettings3} singleton with {@link ShadowQuality.Medium}. Add
 * `AssetsPlugin`, `Transforms3`, and `Graphics` to the world before
 * adding `Render`. Tag camera entities with `ActiveCamera` and use
 * `CameraViewport` to place their views on the canvas. Assign a registered model
 * ID to `Mesh.asset`. The entity begins drawing once the model is decoded and its
 * graphics resources are ready.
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
 * Both backends resolve ambient light and atmospheric fog for each active camera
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
	const { spatial, after = [], ...surface } = options;
	const renderer = resource(
		[Assets, World],
		(assets, world) => new Renderer(assets, surface, world)
	);

	const extraction = resource(() => new InstanceExtraction(), { mainThreadOnly: false });
	const partitions = extraction.partition((work) => work);

	const updateCameras = createCameraSystem().after(...after);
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
						cameras,
						environments,
						environmentAccess,
						directionalLights,
						localLights,
						read(ShadowSettings3),
						read(spatial),
						write(visibility)
					],
					(renderer, cameras, regions, effects, directions, local, settings, index, batch) => {
						const queries = renderer.prepare(
							cameras, regions, effects, directions, local, settings, index.revision
						);
						batch.prepare(index, queries);
					}
				)
					.forceOnMainThread()
					.after(updateCameras, spatial.rebuild)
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
						write(extraction)
					],
					(renderer, _assets, cameras, regions, effects, meshes, directions, local, settings, work) => {
						renderer.prepare(cameras, regions, effects, directions, local, settings);
						renderer.extract(work, meshes);
					}
				)
					.forceOnMainThread()
					.after(updateCameras)
					.meta(instanceMetadata);

	const descriptor = plugin((builder) => {
		builder
			.registerComponent(ShadowSettings3, ShadowQuality.Medium)
			.registerResource(renderer)
			.registerResource(extraction)
			.registerSystem(updateCameras)
			.registerSystem(prepare);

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
					write(extraction)
				],
				(renderer, _assets, meshes, batch, _index, work) => {
					batch.finish();
					renderer.extract(work, meshes, batch);
				}
			)
				.forceOnMainThread()
				.after(query)
				.meta(instanceMetadata);

			builder.registerResource(visibility).registerSystem(query).registerSystem(instances);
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

		const pack = system([write(partitions), meshes], (part, rows) => {
			part.pack(rows);
		})
			.parallel()
			.after(prefix)
			.meta({
				name: '@dark-star/render/packInstances',
				displayName: 'Pack Instances',
				description: 'Packs visible transforms and tints into model order.'
			});

		const draw = system(
			[write(renderer), read(Assets), read(extraction)],
			(renderer, _assets, work) => {
				renderer.draw(work);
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
			.registerSystem(count)
			.registerSystem(prefix)
			.registerSystem(pack)
			.registerSystem(draw);
	}).meta({
		name: '@dark-star/render/Render',
		displayName: 'Render',
		description: 'Installs the native WebGPU and WebGL2 renderer.'
	});

	return Object.assign(descriptor, {
		updateCameras,
		prepare,
		stats: (world: World): RenderStats => world.resources.get(renderer)
	});
};
