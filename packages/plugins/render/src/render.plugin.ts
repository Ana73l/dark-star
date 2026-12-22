import { Assets } from '@dark-star/assets/ecs';
import { plugin, read, resource, system, World, write, type Plugin } from '@dark-star/ecs';

import type { RenderOptions } from './render-options';
import { cameras, lights, meshes, Renderer } from './renderer.resource';

/**
 * Creates the native renderer for a world.
 *
 * @remarks
 * Registers the renderer resource and its main-thread draw system. Add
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
 * cameras and gameplay. Draw reads the index after its publication system.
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

	const inputs = [write(renderer), read(Assets), cameras, meshes, lights] as const;
	const draw = (
		spatial
			? system([...inputs, read(spatial)], (renderer, _assets, cameras, meshes, lights, index) => {
				renderer.draw(cameras, meshes, lights, index);
			}).after(spatial.rebuild)
			: system([...inputs], (renderer, _assets, cameras, meshes, lights) => {
				renderer.draw(cameras, meshes, lights);
			})
	)
		.forceOnMainThread()
		.meta({
			name: '@dark-star/render/draw',
			displayName: 'Draw',
			description: 'Collects visible mesh instances and submits graphics batches.'
		});

	return plugin((builder) => {
		builder.registerResource(renderer).registerSystem(draw);
	}).meta({
		name: '@dark-star/render/Render',
		displayName: 'Render',
		description: 'Installs the native WebGPU and WebGL2 renderer.'
	});
};
