# @dark-star/render-components

Shared 2D and 3D rendering components for [`@dark-star/ecs`](https://github.com/Ana73l/dark-star). Use the same entity data for sprites, meshes, models, cameras, lights, animation, and particle emitters across renderers.

## Install

Add the plugin to a project that already uses `@dark-star/ecs`.

```sh
npm install @dark-star/render-components
```

```sh
pnpm add @dark-star/render-components
```

Install the plugin and its peer dependency together in a new project.

```sh
npm install @dark-star/ecs @dark-star/render-components
```

```sh
pnpm add @dark-star/ecs @dark-star/render-components
```

## Usage

Add `RenderComponents` to your world builder to register the render descriptors. Register whichever transforms your renderer uses alongside it.

```js
import { createWorld, EntityCommands } from '@dark-star/ecs';
import { PerspectiveCamera3, RenderComponents } from '@dark-star/render-components';

const world = await createWorld()
	.addPlugin(RenderComponents)
	.build();

await world.execute([EntityCommands], (commands) => {
	commands.spawn([PerspectiveCamera3], (camera) => {
		camera.fovY = Math.PI / 3;
		camera.near = 0.1;
		camera.far = 100;
	});
});
```

This example creates a camera projection. Pair it with a position and rotation to place the camera in the world. The renderer binds the camera to an output through a render view and provides the asset registries used by renderables.

## Components

| Area | Components |
| --- | --- |
| Visibility and color | `RenderLayers`, `Tint` |
| 2D rendering | `Sprite2`, `DrawOrder2`, `TileMap2`, `Text2` |
| 3D rendering | `Mesh`, `MaterialOverride3`, `Billboard3`, `TransformParent3` |
| Cameras | `ActiveCamera`, `CameraViewport`, `OrthographicCamera2`, `PerspectiveCamera3`, `OrthographicCamera3` |
| Lights and shadows | `Light3`, `DirectionalLight3`, `PointLight3`, `SpotLight3`, `ShadowCaster3`, `LightShadow3` |
| Animation and particles | `AnimationPlayback`, `SkinPose3`, `MorphWeights3`, `ParticleEmitter` |

`CameraViewport` describes a camera's output rectangle for renderers with viewport support. Its coordinates and dimensions are fractions of the output, measured from the top left. Lower `order` values draw first when cameras share an output.

Asset fields hold numeric handles supplied by the renderer. Set `Mesh.asset` to a single mesh or a multi-part model. The entity supplies the root transform for the asset's mesh nodes. `MaterialOverride3` refers to a material set that replaces selected slots of the asset. Texture references and surface properties such as roughness and shininess live in the materials.

[Plugin documentation](https://ana73l.github.io/dark-star/plugins/render-components/)

## License

[Apache-2.0](./LICENSE)
