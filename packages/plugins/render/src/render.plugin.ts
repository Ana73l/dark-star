import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { plugin, read, resource, system, World, write, type Plugin } from '@dark-star/ecs';
import { RenderComponents } from '@dark-star/render-components';
import { Transforms3 } from '@dark-star/transforms3';

import type { RenderOptions } from './render-options';
import { cameras, lights, meshes, Renderer } from './renderer.resource';

/**
 * Creates the native renderer for a world.
 *
 * @remarks
 * Installs the asset manager, 3D transforms, shared render components, and a
 * main-thread draw system. Tag camera entities with `ActiveCamera` and use
 * `CameraViewport` to place their views on the canvas. Assign a registered model
 * ID to `Mesh.asset`. The entity begins drawing once the model is decoded and its
 * graphics resources are ready.
 *
 * The main-world bootstrap supplies the canvas. A worker can install the
 * same plugin configuration with the canvas omitted.
 *
 * @param options - Output canvas, graphics backend settings, and model LODs.
 * @returns A plugin descriptor that initializes the renderer during world build.
 */
export const Render = (options: RenderOptions = {}): Plugin => {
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

	const draw = system(
		[write(renderer), read(Assets), cameras, meshes, lights],
		(renderer, _assets, cameras, meshes, lights) => renderer.draw(cameras, meshes, lights)
	)
		.forceOnMainThread()
		.meta({
			name: '@dark-star/render/draw',
			displayName: 'Draw',
			description: 'Collects visible mesh instances and submits graphics batches.'
		});

	return plugin((builder) => {
		builder
			.addPlugin(AssetsPlugin)
			.addPlugin(Transforms3)
			.addPlugin(RenderComponents)
			.registerResource(renderer)
			.registerSystem(draw);
	}).meta({
		name: '@dark-star/render/Render',
		displayName: 'Render',
		description: 'Installs the native WebGPU and WebGL2 renderer.'
	});
};
