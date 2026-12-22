import { Assets } from '@dark-star/assets/ecs';
import { plugin, read, resource, system, World, write, type Plugin } from '@dark-star/ecs';
import { FrustumQueryBatch3 } from '@dark-star/spatial';

import type { RenderOptions } from './render-options';
import { cameras, lights, meshes, Renderer } from './renderer.resource';
import { InstanceExtraction } from './scene/instance-extraction';

/**
 * Creates the native renderer for a world.
 *
 * @remarks
 * Registers the renderer, visibility and instance extraction systems. Add
 * `AssetsPlugin`, `Transforms3`, and `RenderComponents` to the world before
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
export const Render = (options: RenderOptions = {}): Plugin => {
	const { spatial } = options;
	const surface = {
		canvas: options.canvas,
		backend: options.backend,
		lods: options.lods,
		webglMultiDraw: options.webglMultiDraw,
		opaqueDepthOrder: options.opaqueDepthOrder,
		webgpuOcclusion: options.webgpuOcclusion
	};
	const renderer = resource(
		[Assets, World],
		(assets, world) => new Renderer(assets, surface, world)
	);

	const extraction = resource(() => new InstanceExtraction(), { mainThreadOnly: false });
	const partitions = extraction.partition((work) => work);

	return plugin((builder) => {
		builder.registerResource(renderer).registerResource(extraction);

		const metadata = {
			name: '@dark-star/render/prepareInstances',
			displayName: 'Prepare Instances',
			description: 'Resolves mesh pages and prepares per-camera selection ranges.'
		};

		const prepareInstances = () => {
			if (!spatial) {
				return system(
					[write(renderer), read(Assets), cameras, meshes, lights, write(extraction)],
					(renderer, _assets, cameras, meshes, lights, work) => {
						renderer.prepare(cameras);
						renderer.extract(work, meshes, lights);
					}
				);
			}

			const visibility = resource(() => new FrustumQueryBatch3(), { mainThreadOnly: false });
			const ranges = visibility.partition((batch) => batch.partitions);

			const prepare = system(
				[write(renderer), cameras, read(spatial), write(visibility)],
				(renderer, cameras, index, batch) => {
					batch.prepare(index, renderer.prepare(cameras));
				}
			)
				.forceOnMainThread()
				.after(spatial.rebuild)
				.meta({
					name: '@dark-star/render/prepareVisibility',
					displayName: 'Prepare Visibility',
					description: 'Snapshots active camera frustums and prepares their visibility queries.'
				});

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

			builder.registerResource(visibility).registerSystem(prepare).registerSystem(query);
			return system(
				[write(renderer), read(Assets), meshes, lights, write(visibility), read(spatial), write(extraction)],
				(renderer, _assets, meshes, lights, batch, _index, work) => {
					batch.finish();
					renderer.extract(work, meshes, lights, batch);
				}
			).after(query);
		};

		const prepare = prepareInstances().forceOnMainThread().meta(metadata);

		const count = system([write(partitions), meshes], (part, rows) => {
			part.count(rows);
		})
			.parallel()
			.after(prepare)
			.meta({
				name: '@dark-star/render/countInstances',
				displayName: 'Count Instances',
				description: 'Selects visible models and counts instances in independent page ranges.'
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

		const draw = system([write(renderer), read(Assets), read(extraction)], (renderer, _assets, work) => {
			renderer.draw(work);
		})
			.forceOnMainThread()
			.after(pack)
			.meta({
				name: '@dark-star/render/draw',
				displayName: 'Draw',
				description: 'Publishes instance ranges and submits graphics batches.'
			});

		builder
			.registerSystem(prepare)
			.registerSystem(count)
			.registerSystem(prefix)
			.registerSystem(pack)
			.registerSystem(draw);
	}).meta({
		name: '@dark-star/render/Render',
		displayName: 'Render',
		description: 'Installs the native WebGPU and WebGL2 renderer.'
	});
};
