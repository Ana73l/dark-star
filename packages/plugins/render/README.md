# @dark-star/render

Render 3D meshes from [`@dark-star/ecs`](https://github.com/Ana73l/dark-star) components. Use shared model IDs, camera and light entities, and instanced draws on WebGPU or WebGL2.

## Install

Add the renderer to a project that already uses `@dark-star/ecs`.

```sh
npm install @dark-star/render
```

```sh
pnpm add @dark-star/render
```

Install both packages in a new project.

```sh
npm install @dark-star/ecs @dark-star/render
```

```sh
pnpm add @dark-star/ecs @dark-star/render
```

## Usage

Add `Render({ canvas })` in your world bootstrap. It installs the assets plugin, 3D transforms, the shared render components, and a main-world rendering system. This example uses a canvas with the ID `game` and a model served at `/assets/rover.glb`.

```js
import { createWorld, EntityCommands, read, resource, write } from '@dark-star/ecs';
import {
	ActiveCamera, Assets, DirectionalLight3, Light3, Mesh,
	PerspectiveCamera3, Position3, Render, Rotation3
} from '@dark-star/render';

const GameAssetIds = resource([Assets], (assets) =>
	assets.register({ rover: '/assets/rover.glb' })
);

const world = await createWorld()
	.addPlugin(Render({ canvas: document.querySelector('#game') }))
	.registerResource(GameAssetIds)
	.onStartup([write(Assets), read(GameAssetIds), EntityCommands], async (assets, ids, commands) => {
		await assets.load(ids.rover);

		commands.spawn([ActiveCamera, Position3, Rotation3, PerspectiveCamera3], (position, rotation, camera) => {
			position.z = 8;
			rotation.w = 1;
			camera.fovY = Math.PI / 3;
			camera.near = 0.1;
			camera.far = 100;
		});

		commands.spawn([DirectionalLight3, Light3, Rotation3], (light, rotation) => {
			light.r = 1;
			light.g = 1;
			light.b = 1;
			light.intensity = 3;
			rotation.w = 1;
		});

		commands.spawn(4, [Position3, Mesh], (position, mesh, row) => {
			position.x = (row - 1.5) * 2;
			mesh.asset = ids.rover;
		});
	})
	.build();

let previous = performance.now();
const frame = async (now) => {
	await world.tick((now - previous) / 1000);
	previous = now;
	requestAnimationFrame(frame);
};
requestAnimationFrame(frame);
```

In a multithreaded world, use the same bootstrap on every thread. Pass the canvas from the main-world caller and leave it unset in the worker invocation. The main world owns the graphics resources. Size the canvas drawing buffer to the desired resolution. The renderer resizes its attachments when that size changes.

## Backends and models

`Render` tries WebGPU and falls back to WebGL2 if it cannot acquire a WebGPU device or context. Pass `backend: RenderBackend.WebGL2` or `backend: RenderBackend.WebGPU` to select explicitly.

The renderer loads glTF 2.0 and GLB triangle models, resolves their selected scene's node hierarchy, and batches entities that share a model. The drawing path supports perspective and orthographic cameras, instance transforms and tint, textured metallic-roughness and unlit materials, alpha masks and blending, and a directional light. Tint alpha participates in alpha masking and blending according to the material's alpha mode.

The renderer keeps instance buffers across ticks and uses ECS page revisions to find changes. Position-only updates upload the affected positions. On WebGPU, batches share upload buffers and reuse recorded opaque draws while their geometry, instance ranges, and counts stay stable. The renderer tests ECS page bounds against the camera frustum, subdivides intersecting pages into spatial groups, and tests individual instances along the remaining boundaries.

Assign a different loaded asset ID to `Mesh.asset` to replace an entity's model. Calling `assets.unload(id)` on the asset manager releases the model's graphics resources. Loading the same ID again restores its instances on the next draw.

The importer retains skins, morph targets, and animation clips. This version draws the model's undeformed geometry and authored node transforms. Procedural shapes, animation playback, shadows, reflections, and 2D drawing are future additions.

## Model LODs

Supply simpler models to draw beyond distances measured from the active camera to each entity's position. Keep the base model ID in `Mesh.asset` and load the alternatives through `Assets` as you would any other model. The renderer selects the most distant eligible ready level and falls back to another ready model while assets are loading.

```js
const render = Render({
	canvas,
	lods: [{
		model: '/assets/rover.glb',
		levels: [
			{ distance: 40, model: '/assets/rover-low.glb' },
			{ distance: 100, model: '/assets/rover-distant.glb' }
		]
	}]
});
```

## License

[Apache-2.0](./LICENSE)
