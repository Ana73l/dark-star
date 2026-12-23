# @dark-star/graphics

Shared 2D and 3D rendering components for [`@dark-star/ecs`](https://github.com/Ana73l/dark-star). Build procedural meshes and materials with `@dark-star/assets`, or use the components to share cameras, lights, sprites, and animation data across renderers.

## Install

Add the plugin to a project that already uses `@dark-star/ecs` and `@dark-star/assets`.

```sh
npm install @dark-star/graphics
```

```sh
pnpm add @dark-star/graphics
```

Install the plugin and its peer dependencies together in a new project.

```sh
npm install @dark-star/ecs @dark-star/assets @dark-star/graphics
```

```sh
pnpm add @dark-star/ecs @dark-star/assets @dark-star/graphics
```

## Usage

Add `Graphics` to your world builder to register the render descriptors. Register whichever transforms your renderer uses alongside it.

```js
import { createWorld, EntityCommands } from '@dark-star/ecs';
import { Graphics, PerspectiveCamera3 } from '@dark-star/graphics';

const world = await createWorld()
	.addPlugin(Graphics)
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

## Procedural meshes

Use `mesh(geometry, material)` for a single part. For a model with multiple parts, start with `mesh()` and finish with `build()`. Reusing the same descriptor lets the parts share geometry or a material.

```js
import { AssetManager } from '@dark-star/assets';
import { material, mesh, registerGraphicsLoaders, sphere, unlit } from '@dark-star/graphics';

const assets = new AssetManager();
const stores = registerGraphicsLoaders(assets);
const steel = material({ color: 0x617487, metallic: 0.8, roughness: 0.35 });
const beacon = mesh(sphere({ radius: 0.2 }), unlit({ color: 0xff6600 }));
const tower = mesh()
	.cylinder({ radius: 0.5, height: 3 }, steel)
	.add(beacon.translate(0, 1.7, 0))
	.build();

const { towerId } = await assets.preload({ towerId: tower });
const parts = stores.meshes.get(towerId)?.parts;
```

`registerGraphicsLoaders()` installs CPU loaders for geometry, materials, and meshes. Each loaded part holds a geometry ID, a material ID, and a local transform. Use the same manager to look up those IDs. Call `assets.unload(towerId)` to release the tower and `assets.dispose()` when the manager is no longer needed.

File descriptors from `texture(url)` and `model(url)` require application or renderer loaders for `TextureType` and `ModelType`. Drawing procedural meshes requires a renderer that consumes these stores.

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

[Plugin documentation](https://ana73l.github.io/dark-star/plugins/graphics/)

## License

[Apache-2.0](./LICENSE)
