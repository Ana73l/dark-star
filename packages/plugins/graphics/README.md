# @dark-star/graphics

Shared 2D and 3D rendering components for [`@dark-star/ecs`](https://github.com/Ana73l/dark-star). Build procedural meshes and materials with `@dark-star/assets`, or use the components to share cameras, environments, lights, sprites, and animation data across renderers.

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

## Sprites

Use `sprite()` for an image or a rectangular region. Use `spriteSheet()` for a regular grid of frames. Frame coordinates start at the top left and count columns to the right and rows down.

```js
import { sprite, spriteSheet, texture } from '@dark-star/graphics';

const icon = sprite('/icon.png');
const atlas = texture('/items.png');
const key = sprite(atlas, { region: { x: 0, y: 32, width: 12, height: 24 } });
const items = spriteSheet(atlas, { frameWidth: 16, frameHeight: 16 });
const coin = items.frame(2, 0);
```

Each descriptor can be passed to `assets.preload()`. Store the returned ID in `Sprite2.asset`. Reusing the same texture descriptor lets the key and coin share the decoded image. The [native renderer](../render/README.md#drawing-sprites) installs the image loader and draws the sprites on WebGPU or WebGL2.

### Animation clips

Name each action once on a sheet or imported model. The asset manager assigns IDs to the base asset and each clip in the same world.

```js
import { model, spriteSheet } from '@dark-star/graphics';

const knight = spriteSheet('/knight.png', { frameWidth: 32, frameHeight: 48 })
	.clips({
		idle: { row: 0, frames: 4, fps: 6 },
		walk: { row: 1, column: 0, frames: 8, fps: 12 }
	});

const archer = model('/archer.glb')
	.bakeBones({ fps: 24 })
	.clips({ idle: 'Idle', walk: 'Walking' });
```

After `const ids = await assets.preload({ knight })`, set `Sprite2.asset` to `ids.knight.asset` and `Animation.clip` to `ids.knight.clips.walk`. Set `Animation.speed` to `1` for normal playback and `Animation.loop` to `true` to repeat. Sheet clips advance to the right, starting at column zero unless specified.

For a 3D archer, preload the model group and assign `ids.archer.asset` to `Mesh.asset` and `ids.archer.clips.walk` to `Animation.clip`. The [renderer](../render/README.md#animation) samples the selected glTF animations at load time and plays them on the GPU. Use `.bakeBones({ fps: 24 })` to choose the sampling rate, or omit it for the default of 30 samples per second. Each archer can play a different action while sharing the same model data.

The pivot defaults to the center of the image. Set `pivot: { x: 0.5, y: 1 }` to anchor the bottom edge at the entity's position. Set `pixelsPerUnit` to control how many pixels span one world unit before applying `Scale2`.

## Particle effects

Build an effect once and reuse its asset ID for ongoing emission or individual bursts. A rocket can flash as it starts, then emit smoke until the engine shuts off.

```ts
import { Assets } from '@dark-star/assets/ecs';
import { EntityCommands } from '@dark-star/ecs';
import {
	ParticleEmitter, overLifetime, particleEffect, range, sprite
} from '@dark-star/graphics';
import { Position3 } from '@dark-star/transforms3';

const engine = particleEffect()
	.burst(1, {
		sprite: sprite('/vfx/flash.png'),
		lifetime: 0.1,
		size: 2
	})
	.continuous(25, {
		sprite: sprite('/vfx/smoke.png'),
		lifetime: range(1, 2),
		velocity: { y: range(-2, -1) },
		size: overLifetime(0.25, 1.5),
		opacity: overLifetime(0.7, 0)
	})
	.build();

const assets = world.resources.get(Assets);
const { exhaust } = await assets.preload({ exhaust: engine });

await world.execute([EntityCommands], commands => {
	commands.spawn([Position3, ParticleEmitter], (position, emitter) => {
		position.y = 3;
		emitter.effect = exhaust;
		emitter.rateScale = 1;
		emitter.emitting = true;
	});
});
```

For a trail that stays evenly spaced at different speeds, use `.perDistance(4, options)` to emit four particles per scene unit. Increment `emitter.motionRevision` when teleporting to skip the jump. Set `emitter.seed` to a nonzero value to repeat the random samples each time emission starts.

For a continuous streak, attach a [ribbon effect](https://ana73l.github.io/dark-star/plugins/graphics/#ribbon-trails) to a moving emitter. Each point stays in world space for its lifetime, so the tail fades naturally after the projectile disappears.

```ts
const tracer = particleEffect()
	.ribbon({
		sprite: sprite('/vfx/trail.png'),
		lifetime: 0.6,
		width: overLifetime(0.3, 0),
		minDistance: 0.05,
		opacity: overLifetime(1, 0)
	})
	.build();
```

Burst, continuous and distance layers accept a `delay` in seconds. Continuous and distance layers also accept a `duration`. Call `.loop(seconds)` before `.build()` to repeat the timeline while the emitter runs. For one-shot effects, use `ParticleBurst2` or `ParticleBurst3`. Their directional counterparts, `DirectionalParticleBurst2` and `DirectionalParticleBurst3`, aim the local +Y axis along an impact normal.

Choose a color at birth with `colorRange(from, to)` or interpolate colors over a lifetime with `gradient(...stops)`. A `sizeScale` range varies the size curve per particle. For sparks, set `alignment: ParticleAlignment.Velocity` and `stretch: 0.05` to extend each sprite by 50 milliseconds of projected travel.

For 3D smoke, set `softDistance: 0.5` to fade over the last half unit before an opaque surface. Enable `fog` and `receiveShadows` independently to use the camera’s fog and directional shadows. Set `sort: ParticleSort.BackToFront` for alpha layers whose colors overlap visibly. WebGPU sorts indices on the GPU, while WebGL2 sorts on the CPU and uploads the ordered particles for each camera. Additive sparks use the default submission order.

Attach `Position2` for a 2D camera. Ribbons use a sprite. Other layers accept a sprite, a sprite-sheet clip or a mesh. Particles normally stay where they were emitted as the source moves. Set `space: ParticleSpace.Local` to keep them attached. See the [particle guide](https://ana73l.github.io/dark-star/plugins/graphics/#particle-effects) for shapes, forces, lifetime curves and burst events.

## Sky textures

Use `panorama()` for a single 2:1 equirectangular image or `cubemap()` for six square faces of equal size. Both factories accept URLs or existing `texture()` descriptors.

```js
import { cubemap, panorama } from '@dark-star/graphics';

const forest = panorama('/skies/forest.jpg');
const mountains = cubemap({
	positiveX: '/skies/px.png',
	negativeX: '/skies/nx.png',
	positiveY: '/skies/py.png',
	negativeY: '/skies/ny.png',
	positiveZ: '/skies/pz.png',
	negativeZ: '/skies/nz.png'
});
```

Pass the descriptor to `assets.preload()` and assign its ID to `Skybox3.asset`. Set `Skybox3.intensity` to `1` for the original brightness. Add `Rotation3` to orient the horizon or `Environment3` to blend skies. See [Sky backgrounds](../render/README.md#sky-backgrounds) for the renderer setup.

## Procedural meshes

Start with `mesh()`, add one or more shapes, then call `build()` to capture the descriptor. Reusing the same descriptor lets the parts share geometry or a material.

```js
import { AssetManager } from '@dark-star/assets';
import { material, mesh, registerGraphicsLoaders, unlit } from '@dark-star/graphics';

const assets = new AssetManager();
const stores = registerGraphicsLoaders(assets);
const steel = material({ color: 0x617487, metallic: 0.8, roughness: 0.35 });
const light = unlit({ color: 0xff6600 });
const beacon = mesh()
	.sphere({ radius: 0.2 }, light)
	.build();
const tower = mesh()
	.cylinder({ radius: 0.5, height: 3 }, steel)
	.add(beacon.translate(0, 1.7, 0))
	.build();

const { towerId } = await assets.preload({ towerId: tower });
const parts = stores.meshes.get(towerId)?.parts;
```

`registerGraphicsLoaders()` installs CPU loaders for geometry, materials, and meshes. Each loaded part holds a geometry ID, a material ID, and a local transform. Use the same manager to look up those IDs. Call `assets.unload(towerId)` to release the tower and `assets.dispose()` when the manager is no longer needed.

When using [`@dark-star/render`](../render/README.md), add `AssetsPlugin`, `Transforms3`, `Graphics`, and `Render({ canvas })` to the world. The renderer installs its own loaders for procedural meshes, `texture(url)`, `model(url)`, and plain glTF and GLB URLs. Reserve `registerGraphicsLoaders()` for standalone managers, where file descriptors require decoders for `TextureType` and `ModelType`.

## Automatic levels of detail

Call `.autoLods()` on a mesh builder or imported model to have `@dark-star/render` generate lower-detail geometry when the asset loads. Cameras choose a level independently while entities keep the original asset ID.

```js
import { mesh, model } from '@dark-star/graphics';

const rover = model('/models/rover.glb')
	.autoLods();
const beacon = mesh()
	.sphere()
	.autoLods(
		{ distance: 40, ratio: 0.5 },
		{ distance: 100, ratio: 0.15 }
	)
	.build();
```

The defaults target 50%, 20% and 5% of the original triangles at projected diameters of 128, 48 and 16 framebuffer pixels. Custom levels take strictly decreasing ratios between 0 and 1 and either increasing `distance` values or decreasing `maxProjectedDiameter` values. Choose one measurement per asset.

For an animated character, call `.autoLods()` before `.clips()`. The native renderer uses poses from the selected clips to help preserve bends at joints. Switching levels keeps the character at the same point in its animation.

```js
const archer = model('/models/archer.glb')
	.autoLods()
	.clips({ idle: 'Idle', walk: 'Walk' });
```

Generated levels share materials, textures and animation data. Open edges and seams can limit the reduction. Skinned primitives without a baked animation and primitives with morph targets keep their original geometry. Use explicit levels to swap materials or replace a distant mesh with a silhouette.

## Explicit levels of detail

Each alternative replaces the entire model for a camera. Supply increasing distances in world units or decreasing `maxProjectedDiameter` values in pixels. The asset manager loads these alternatives with the base descriptor.

```js
import { mesh, model, unlit } from '@dark-star/graphics';

const paint = unlit({ color: 0x44cc66 });
const distant = mesh()
	.box({ width: 2 }, paint)
	.build();

const enemy = mesh()
	.box({ width: 2 }, paint)
	.sphere({ radius: 0.4, position: [0, 0.5, 0] }, paint)
	.lods({ distance: 80, model: distant })
	.build();

const imported = model('/models/enemy.glb')
	.lods({ maxProjectedDiameter: 24, model: distant });
```

## Components

| Area | Components |
| --- | --- |
| Visibility and color | `Hidden`, `RenderLayers`, `Tint` |
| 2D rendering | `Sprite2`, `DrawOrder2`, `TileMap2`, `Text2` |
| 3D rendering | `Mesh`, `MaterialOverride3`, `Billboard3`, `TransformParent3` |
| Cameras | `ActiveCamera`, `CameraViewport`, `OrthographicCamera2`, `PerspectiveCamera3`, `OrthographicCamera3` |
| 3D camera controls | `OrbitCamera3`, `FollowCamera3`, `FlyCamera3` |
| Environments | `Environment3`, `EnvironmentVolume3`, `Skybox3` |
| Ambient lighting | `AmbientLight3`, `HemisphereLight3`, `AmbientHorizon3` |
| Fog | `Fog3`, `HeightFog3`, `FogVolume3` |
| Lights and shadows | `Light3`, `DirectionalLight3`, `PointLight3`, `SpotLight3`, `ShadowCaster3`, `ShadowReceiver3`, `LightShadow3` |
| Animation and particles | `Animation`, `SkinPose3`, `MorphWeights3`, `ParticleEmitter` |

Use `commands.attach(id, Hidden)` to hide a sprite or mesh from all cameras. A hidden mesh stops casting shadows while its animation continues. Use `commands.detach(id, Hidden)` to show it again with its original `RenderLayers` mask.

`CameraViewport` describes a camera's output rectangle for renderers with viewport support. Its coordinates and dimensions are fractions of the output, measured from the top left. Lower `order` values draw first when cameras share an output.

Use `OrbitCamera3` to circle a point, add `FollowCamera3` to track an entity, or use `FlyCamera3` to move freely. Both controllers default to `CameraUp.Y`. Choose `CameraUp.Z` for worlds with an XY ground plane. The [native renderer](../render/README.md#camera-controls) updates `Position3` and `Rotation3` from these components before drawing.

Asset fields hold numeric handles supplied by the renderer. Set `Mesh.asset` to a single mesh or a multi-part model. The entity supplies the root transform for the asset's mesh nodes. `MaterialOverride3` refers to a material set that replaces selected slots of the asset. Texture references and surface properties such as roughness and shininess live in the materials.

Pair `Light3` with one light kind. Use `DirectionalLight3` with `Rotation3` for sunlight or `PointLight3` with `Position3` for a lamp. A `SpotLight3` needs both transforms. Directional lights and spotlights shine along local negative Z. Set the range of each lamp in world units and the spotlight's inner and outer half-angles in radians. See the [lighting examples](https://ana73l.github.io/dark-star/plugins/graphics/#lights-and-shadows).

Add `LightShadow3` to a directional light and choose shadow participation per mesh entity. Terrain can use `ShadowReceiver3` alone, while a building can use both `ShadowCaster3` and `ShadowReceiver3`. The [native renderer](../render/README.md#shadow-settings) draws cascaded shadows for the first active directional light with `LightShadow3` on each camera's layers. Other lights still illuminate shaded surfaces. The world controls quality through `ShadowSettings3`.

## Environments

Group a sky, ambient light and fog on an `Environment3` entity. Set `weight` to `1` for full influence. A gameplay system can fade an environment by changing its weight or give a weather event higher priority than the usual conditions.

Pair the `AmbientLight3` tag with `Light3` for uniform light. Add `HemisphereLight3` for a separate ground color and `AmbientHorizon3` for a third color on vertical surfaces. Use `FogMode` to select the distance curve for `Fog3` and add `HeightFog3` to vary exponential fog with elevation.

Use `EnvironmentVolume3` to change camera settings as the camera enters a region. Use `FogVolume3` for a patch of mist visible from outside its shape. Both use a boundary supplied separately by [`@dark-star/geometry3`](../geometry3/README.md).

The native [renderer](../render/README.md#lighting-and-fog) evaluates these effects per camera on WebGPU and WebGL2. See [Environments](https://ana73l.github.io/dark-star/plugins/graphics/#environments) for field definitions and examples.

[Plugin documentation](https://ana73l.github.io/dark-star/plugins/graphics/)

## License

[Apache-2.0](./LICENSE)
