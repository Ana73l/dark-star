# @dark-star/render

Draw 2D sprites and 3D meshes from [`@dark-star/ecs`](https://github.com/Ana73l/dark-star) components. Both WebGPU and WebGL2 support instanced drawing, shared assets and multiple cameras.

## Install

Install the renderer with its peer dependencies. A project that already uses `@dark-star/ecs` can add the remaining packages together.

```sh
npm install @dark-star/render @dark-star/assets @dark-star/graphics @dark-star/spatial @dark-star/geometry2 @dark-star/geometry3 @dark-star/transforms2 @dark-star/transforms3
```

```sh
pnpm add @dark-star/render @dark-star/assets @dark-star/graphics @dark-star/spatial @dark-star/geometry2 @dark-star/geometry3 @dark-star/transforms2 @dark-star/transforms3
```

Import each component or resource from the package that defines it. The renderer uses `@dark-star/spatial` internally even when the world has no spatial index.

## Usage

Add `AssetsPlugin`, `Transforms3`, and `Graphics` in the world bootstrap. `Render({ canvas })` registers its systems in `RenderPhase` under `PostTick`. Camera and animation updates run before visibility, instance extraction and drawing. This example uses a canvas with the ID `game` and a model served at `/assets/rover.glb`.

```js
import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { Startup, system, createWorld, EntityCommands, read, resource, write } from '@dark-star/ecs';
import {
	ActiveCamera, DirectionalLight3, Graphics, Light3, Mesh, PerspectiveCamera3
} from '@dark-star/graphics';
import { Render } from '@dark-star/render';
import { Position3, Rotation3, Transforms3 } from '@dark-star/transforms3';

const GameAssetIds = resource([Assets], (assets) =>
	assets.register({ rover: '/assets/rover.glb' })
);

const setupScene = system([write(Assets), read(GameAssetIds), EntityCommands], async (assets, ids, commands) => {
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
});

const world = await createWorld()
	.addPlugin(AssetsPlugin)
	.addPlugin(Transforms3)
	.addPlugin(Graphics)
	.addPlugin(Render({ canvas: document.querySelector('#game') }))
	.registerResource(GameAssetIds)
	.registerSystem(setupScene, Startup)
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

## Drawing sprites

Give each sprite a `Position2` and set `Sprite2.asset` to an asset ID. A 2D camera needs `ActiveCamera`, `OrthographicCamera2` and `Position2`. A 640 by 320 canvas with a camera height of five world units shows ten units across.

The first two frames of `/characters.png` each occupy 32 by 48 pixels. Setting the pivot at the bottom center puts both characters' feet on the same line.

```js
import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { Startup, system, createWorld, EntityCommands, write } from '@dark-star/ecs';
import {
	ActiveCamera, Graphics, OrthographicCamera2, Sprite2, spriteSheet
} from '@dark-star/graphics';
import { Render } from '@dark-star/render';
import { Position2, Transforms2 } from '@dark-star/transforms2';

const canvas = document.createElement('canvas');
canvas.width = 640;
canvas.height = 320;
document.body.append(canvas);

const characters = spriteSheet('/characters.png', {
	frameWidth: 32,
	frameHeight: 48,
	pixelsPerUnit: 32,
	pivot: { x: 0.5, y: 1 }
});

const setupScene = system([write(Assets), EntityCommands], async (assets, commands) => {
	const { scout, guard } = await assets.preload({
		scout: characters.frame(0, 0),
		guard: characters.frame(1, 0)
	});

	commands.spawn([ActiveCamera, OrthographicCamera2, Position2], (camera) => {
		camera.height = 5;
	});

	commands.spawn(2, [Sprite2, Position2], (sprite, position, index) => {
		sprite.asset = index === 0 ? scout : guard;
		position.x = index === 0 ? -1 : 1;
		position.y = -0.75;
	});
});

const world = await createWorld()
	.addPlugin(AssetsPlugin)
	.addPlugin(Transforms2)
	.addPlugin(Graphics)
	.addPlugin(Render({ canvas }))
	.registerSystem(setupScene, Startup)
	.build();

await world.tick();
```

Use `sprite('/icon.png')` for a whole image. Both backends sample the nearest pixel without mipmaps to keep neighboring frames out of the image. Consecutive sprites that share a texture draw in one instanced call per view. `renderer.stats(world).countInstances(id)` counts the visible instances of an individual frame across all views.

Add `Rotation2`, `Scale2` or `Tint` to change individual instances. Positive rotations turn counterclockwise, negative scales mirror the image, and tint multiplies the sampled color in linear space. Lower `DrawOrder2.order` values draw first, with a default of zero. Assign distinct values where the order of overlapping sprites matters.

The renderer draws 2D views over the finished 3D scene. Use `CameraViewport` to position each 2D view and `RenderLayers` to filter its sprites. A 2D view preserves the scene underneath wherever its sprites are transparent.

## Particles

Load a [particle effect](https://ana73l.github.io/dark-star/plugins/graphics/#particle-effects) through `Assets`. The renderer draws persistent sources with `ParticleEmitter` and consumes one-shot requests from `ParticleBurst2` and `ParticleBurst3` during `RenderPhase`. A hit needs only the effect ID and its position.

```ts
import { Assets } from '@dark-star/assets/ecs';
import { write } from '@dark-star/ecs';
import {
	ParticleBlend, ParticleBurst3, overLifetime, particleEffect, range, sprite
} from '@dark-star/graphics';

const sparks = particleEffect()
	.burst(12, {
		sprite: sprite('/vfx/spark.png'),
		lifetime: range(0.25, 0.5),
		speed: range(3, 8),
		acceleration: [0, -9.81, 0],
		size: overLifetime(0.2, 0.02),
		blend: ParticleBlend.Additive
	})
	.build();

const assets = world.resources.get(Assets);
const ids = await assets.preload({ sparks });

await world.execute([write(ParticleBurst3)], bursts => {
	bursts.emit({ effect: ids.sparks, x: 2, y: 1, z: 0 });
});
```

Emit `DirectionalParticleBurst2` or `DirectionalParticleBurst3` from `@dark-star/graphics` for an oriented impact. Add `directionX`, `directionY` and, in 3D, `directionZ` to the position and effect ID. Each burst layer plays once at its delay, even on a looping effect. Pending bursts keep their launch pose while paused. The renderer discards new requests during a pause.

Persistent emitters support [timed layers, distance trails and seeded replay](https://ana73l.github.io/dark-star/plugins/graphics/#trails-and-timing). Both backends account for the fraction of a tick since birth. The vertex shader samples gradients over normalized age and projects velocity separately for each camera when aligning or stretching a sprite.

[Ribbon trails](https://ana73l.github.io/dark-star/plugins/graphics/#ribbon-trails) share a draw batch across emitters with the same layer, dimension and camera mask. Each camera expands the path into a facing strip. Completed segments stay on the GPU while the renderer updates up to two leading segments per trail. Each segment counts toward `ParticleSettings.maxParticles`. Increase `minDistance` to reduce the number of segments along a long path.

By default the renderer batches births across sources and uploads only the new records. The vertex shader evaluates simple motion from age. Layers with drag, turbulence or attractors update persistent state once per tick using WebGPU compute or WebGL2 transform feedback. A second camera reuses that state. 3D particles test scene depth without writing it, while 2D particles composite after sprites. Particle meshes use unlit rest-pose geometry.

Use `softDistance` to soften intersections with opaque surfaces in world units. WebGPU samples the scene depth in a read-only pass. WebGL2 copies depth for the current viewport. A layer can also use camera fog with `fog: true` or receive directional shadows with `receiveShadows: true`. All three effects are optional.

For overlapping 3D smoke, `sort: ParticleSort.BackToFront` orders centers within an alpha layer for each camera. World-space emitters share the layer’s order, while local-space emitters sort separately. See [Smoke in a 3D scene](https://ana73l.github.io/dark-star/plugins/graphics/#smoke-in-a-3d-scene) for a complete layer.

WebGPU keeps particle records on the GPU and sorts indices for each view. Each sorted layer’s allocated pages must fit in one storage buffer binding, at 48 bytes per particle slot. WebGL2 integrates ordered layers on the CPU and uploads the visible records in camera order. Both backends advance motion once per tick, even in split screen.

Write `ParticleSettings` to pause simulation (`paused`), scale new births (`emissionScale`), cap occupied slots (`maxParticles`) or clear the effect pool (`enabled: false`). `renderer.stats(world).particleCount` reports occupied slots, including shorter-lived particles waiting for their group to expire. Use an ECS entity for any projectile that needs its own gameplay state.

## Animation

Pair `Sprite2` with `Animation` to play a [named clip](../graphics/README.md#animation-clips) from a sprite sheet. Load the group once during startup and share the IDs across instances.

```js
import { Assets } from '@dark-star/assets/ecs';
import { EntityCommands, write } from '@dark-star/ecs';
import { Animation, Sprite2, spriteSheet } from '@dark-star/graphics';
import { Position2 } from '@dark-star/transforms2';

const knight = spriteSheet('/knight.png', {
	frameWidth: 32,
	frameHeight: 48,
	pixelsPerUnit: 32
})
	.clips({
		idle: { row: 0, frames: 4, fps: 6 },
		walk: { row: 1, frames: 8, fps: 12 }
	});

await world.execute([write(Assets), EntityCommands], async (assets, commands) => {
	const ids = await assets.preload({ knight });

	commands.spawn([Sprite2, Animation, Position2], (sprite, animation) => {
		sprite.asset = ids.knight.asset;
		animation.clip = ids.knight.clips.walk;
		animation.speed = 1;
		animation.loop = true;
	});
});
```

For a 3D character, pair `Mesh` with `Animation`. Map each action to the exact name of a clip in the glTF or GLB file. A missing name leaves that action inactive.

```js
import { Assets } from '@dark-star/assets/ecs';
import { EntityCommands, write } from '@dark-star/ecs';
import { Animation, Mesh, model } from '@dark-star/graphics';
import { Position3 } from '@dark-star/transforms3';

const archer = model('/archer.glb')
	.bakeBones({ fps: 24 })
	.clips({ idle: 'Idle', walk: 'Walking' });

await world.execute([write(Assets), EntityCommands], async (assets, commands) => {
	const ids = await assets.preload({ archer });

	commands.spawn([Mesh, Animation, Position3], (part, animation, position) => {
		part.asset = ids.archer.asset;
		animation.clip = ids.archer.clips.walk;
		animation.speed = 1;
		animation.loop = true;
		position.z = -5;
	});
});
```

Pass elapsed seconds to `world.tick(deltaSeconds)`. The renderer uses `Time.elapsedSeconds` so sprites and meshes keep their place even when offscreen. Each instance has its own speed and loop flag. A speed of zero holds the frame at `startOffset`, which defaults to zero.

Choose clips in `Tick` so `updateAnimations` sees the new selection in `RenderPhase`. Changing the active clip sets `startTime` to the current simulation time and clears `startOffset`. Assigning the same clip preserves playback. An unset, unloaded or incompatible selection displays the base sprite until a compatible clip becomes available.

Systems on the main thread or workers can request `read(AnimationClips)` from `@dark-star/render`. Use `clips.has(id)` to check availability, `clips.owner(id)` to find the base asset ID and `clips.duration(id)` to read seconds at normal speed. The last two return zero when the clip is unavailable.

## Procedural meshes

`Render` installs the geometry, material, mesh, image and model loaders in the world's asset manager. Load a descriptor in the same startup system as any file assets and assign the resulting ID to `Mesh.asset`. The standalone `registerGraphicsLoaders()` helper is for a separate CPU-only manager.

```js
import { material, mesh, model, texture, unlit } from '@dark-star/graphics';

const paint = material({
	baseColorTexture: texture('/assets/paint.png'),
	roughness: 0.45
});
const lamp = unlit({ color: 0xff6600 });
const tower = mesh()
	.cylinder({ height: 3, radius: 0.5 }, paint)
	.sphere({ radius: 0.2, position: [0, 1.7, 0] }, lamp)
	.lods({ distance: 60, model: model('/assets/tower-low.glb') })
	.build();
```

All parts share the entity transform. Local part transforms contribute to the bounds used for culling. Reusing the same geometry or texture descriptor shares the loaded data between models. Lit custom triangles without normals get flat face normals. Base color alpha below one selects blending.

`texture(url)` accepts images supported by the browser bitmap decoder and DDS files on BC-capable devices. The renderer resolves relative image and model locations against the asset manager's base URL. A repeated descriptor reuses its ID, while a plain URL and a descriptor remain separate registrations.

## Visibility

Attach [`Hidden`](../graphics/README.md#components) from `@dark-star/graphics` to exclude a sprite or mesh from all cameras and shadow passes. Detach it to resume drawing with the same render layers. These changes apply after the world commits the commands. Animation playback and spatial queries continue while the entity is hidden.

## Spatial culling

`Render({ canvas })` tests mesh pages directly. If gameplay already maintains a 3D index, pass its descriptor to `Render` so all cameras can query the same published data. The renderer never builds a second grid.

```ts
import { AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld } from '@dark-star/ecs';
import { Geometry3 } from '@dark-star/geometry3';
import { Graphics } from '@dark-star/graphics';
import { Render } from '@dark-star/render';
import { PackedGrid3, Spatial3, SpatialIndex3 } from '@dark-star/spatial';
import { Transforms3 } from '@dark-star/transforms3';

const canvas = document.createElement('canvas');
document.body.append(canvas);
const grid = {
	cellSize: 8,
	bounds: { minX: -256, minY: -256, minZ: -32, maxX: 256, maxY: 256, maxZ: 32 }
};

const world = await createWorld()
	.addPlugin(AssetsPlugin)
	.addPlugin(Transforms3)
	.addPlugin(Graphics)
	.addPlugin(Geometry3)
	.addPlugin(Spatial3(PackedGrid3, grid))
	.addPlugin(Render({ canvas, spatial: SpatialIndex3 }))
	.build();
```

For the default spatial source, attach `Point3` to index the mesh origin, or use `Box3` or `Sphere3` for shared gameplay geometry. An explicit `Aabb3` overrides the local shape and should enclose the mesh origin. Order movement and bounds updates before `SpatialIndex3.prepare`. After `SpatialIndex3.rebuild`, the renderer prepares one frustum per active camera. `PackedGrid3` distributes large queries across available workers and reuses unchanged layers for fixed views. Smaller queries and custom backends run synchronously. The main thread collects the results in viewport order before drawing.

Only meshes on pages covered by the index contribute to query padding. For example, a large terrain mesh outside an enemy index cannot widen the search for enemies. The renderer checks candidates against the original frustum and `RenderLayers`. It tests a page directly if the index does not cover it or its meshes outgrow the previous frame's padding.

For a dedicated index, `MeshSpatialSource` reads `Position3` columns directly from entities with `Mesh`. It treats `SpatialStatic` meshes as stationary. Other systems querying this index see the mesh origins as points.

```ts
import { AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld } from '@dark-star/ecs';
import { Graphics } from '@dark-star/graphics';
import { MeshSpatialSource, Render } from '@dark-star/render';
import { PackedGrid3, Spatial3, spatialIndex3 } from '@dark-star/spatial';
import { Transforms3 } from '@dark-star/transforms3';

const canvas = document.createElement('canvas');
document.body.append(canvas);
const visibility = spatialIndex3(PackedGrid3, {
	cellSize: 8,
	bounds: { minX: -256, minY: -256, minZ: -32, maxX: 256, maxY: 256, maxZ: 32 }
}, MeshSpatialSource);

const world = await createWorld()
	.addPlugin(AssetsPlugin)
	.addPlugin(Transforms3)
	.addPlugin(Graphics)
	.addPlugin(Spatial3([visibility]))
	.addPlugin(Render({ canvas, spatial: visibility }))
	.build();
```

Order mesh movement before `visibility.prepare`. Custom indexes must support `queryFrustumPages()` and expose whole ECS pages for both moving and stationary sources. Implement the [page coverage contract](../spatial/README.md#page-oriented-queries) to let the renderer skip rejected rows. The renderer tests mesh bounds directly on pages without confirmed coverage, so a zero spatial category mask never hides a mesh.

When comparing approaches, include index maintenance in frame timing. Direct tests can be faster when most meshes move each tick.

## Camera controls

Attach a controller to an active camera to let `Render` update its `Position3` and `Rotation3` each tick. A camera without a controller keeps the transform set by the application. Controls work with both 3D projections and require no input plugin or DOM listeners.

For a turntable view, place the orbit target at the center of the model and advance the yaw in radians. The control system runs in `Tick`, so `updateCameras` sees the new yaw in the same frame.

```js
import { AssetsPlugin } from '@dark-star/assets/ecs';
import { Startup, system, createWorld, EntityCommands, query, read, Time, write } from '@dark-star/ecs';
import { ActiveCamera, Graphics, OrbitCamera3, PerspectiveCamera3 } from '@dark-star/graphics';
import { Render } from '@dark-star/render';
import { Position3, Rotation3, Transforms3 } from '@dark-star/transforms3';

const turntable = query()
	.with(ActiveCamera, OrbitCamera3)
	.select(write(OrbitCamera3))
	.system([read(Time)], (rows, time) => {
		for (const [count, orbit] of rows) {
			for (let row = 0; row < count; row++) {
				orbit.yaw[row] += time.deltaSeconds * 0.5;
			}
		}
	});

const canvas = document.createElement('canvas');
document.body.append(canvas);
const renderer = Render({ canvas });
const setupScene = system([EntityCommands], (commands) => {
	commands.spawn(
		[ActiveCamera, OrbitCamera3, PerspectiveCamera3, Position3, Rotation3],
		(orbit, lens) => {
			orbit.distance = 8;
			orbit.pitch = Math.PI / 6;
			lens.fovY = Math.PI / 3;
			lens.near = 0.1;
			lens.far = 100;
		}
	);
});

const world = await createWorld()
	.addPlugin(AssetsPlugin)
	.addPlugin(Transforms3)
	.addPlugin(Graphics)
	.registerSystem(turntable)
	.addPlugin(renderer)
	.registerSystem(setupScene, Startup)
	.build();

await world.tick(1 / 60);
```

| Component from `@dark-star/graphics` | Control |
| --- | --- |
| `OrbitCamera3` | Pan with `targetX`, `targetY` and `targetZ`. Adjust `distance` for a closer perspective view. For an orthographic view, adjust the lens height to zoom. |
| `FollowCamera3` | Add to an orbit camera and set `target` to a full entity ID. The pivot follows its position plus a world-space offset. Losing the target leaves the pivot at its last position. |
| `FlyCamera3` | Set yaw and pitch in radians and the signed local speeds `right`, `up` and `forward` in units per second. The renderer integrates these speeds using `Time.deltaSeconds`. |

Both controllers default to Y up and face negative Z at zero angles. Set `upAxis` to `CameraUp.Z` for a Z-up scene where zero angles face negative X. Use one controller per camera. Orbit takes precedence if both are attached.

For picking against the last displayed frame, read camera transforms in `Tick`. To align billboards with the new pose before drawing, import `RenderPhase` and `updateCameras` from `@dark-star/render`. Chain `.after(updateCameras).before(renderer.prepare)` on the billboard system and register it with `builder.registerSystem(faceCamera, RenderPhase)`.

### Picking

Create a `CameraProjection3` once and call `set(position, rotation, lens, aspect)` with the camera's component views and viewport width divided by height. It copies the values, so the projection can outlive the query callback. For a pointer inside the viewport, convert its local coordinates to the range from −1 to 1 with positive Y pointing up.

```js
import { CameraProjection3 } from '@dark-star/render';

const view = new CameraProjection3();
const pick = (index, position, rotation, lens, x, y, width, height) => {
	view.set(position, rotation, lens, width / height);
	const ray = view.ray(2 * x / width - 1, 1 - 2 * y / height);
	return index.raycast(ray);
};
```

`ray()` returns a normalized `Ray3` spanning the near and far planes. `project(x, y, z)` converts a world point back to viewport coordinates and forward depth, returning `undefined` outside the clipping depth range. Each method reuses its own result, so copy any values needed after the next call.

## Camera viewports

Each entity tagged `ActiveCamera` with a supported projection and transform draws a view. An active camera without `CameraViewport` covers the canvas at order `0`. Add `CameraViewport` to render split-screen views or a minimap. Its rectangle uses fractions of the canvas measured from the top left and is clipped to the canvas. Lower `order` values draw first, and equal values draw in entity ID order. A later view clears its rectangle before drawing if it overlaps an earlier view.

```js
import { EntityCommands } from '@dark-star/ecs';
import { ActiveCamera, CameraViewport, OrthographicCamera3 } from '@dark-star/graphics';
import { Position3, Rotation3 } from '@dark-star/transforms3';

await world.execute([EntityCommands], (commands) => {
	commands.spawn(
		[ActiveCamera, CameraViewport, OrthographicCamera3, Position3, Rotation3],
		(viewport, camera, position, rotation) => {
			viewport.x = 0.72;
			viewport.y = 0.04;
			viewport.width = 0.24;
			viewport.height = 0.24;
			viewport.order = 1;
			camera.height = 50;
			camera.near = 0.1;
			camera.far = 100;
			position.y = 40;
			rotation.x = -Math.SQRT1_2;
			rotation.w = Math.SQRT1_2;
		}
	);
});
```

Attach or detach `ActiveCamera` to switch views at runtime. Visibility, model LODs, and transparent sorting are evaluated for each viewport. Models, textures, and materials are shared across views.

## Sky backgrounds

In a world with the renderer and an active 3D camera, load a [sky texture](../graphics/README.md#sky-textures) and spawn a `Skybox3`. Both WebGL2 and WebGPU draw the sky behind opaque geometry and before transparent surfaces.

```js
import { Assets } from '@dark-star/assets/ecs';
import { EntityCommands, write } from '@dark-star/ecs';
import { panorama, Skybox3 } from '@dark-star/graphics';

const forest = panorama('/skies/forest.jpg');

await world.execute([write(Assets), EntityCommands], async (assets, commands) => {
	const ids = await assets.preload({ forest });

	commands.spawn([Skybox3], (sky) => {
		sky.asset = ids.forest;
		sky.intensity = 1;
	});
});
```

Use a 2:1 panorama or six equally sized square cubemap faces. The renderer samples standard bitmap images in sRGB. `intensity` scales the linear color of the sky independently of ambient lighting.

Moving a camera leaves the sky at the horizon. Rotate the sky entity with `Rotation3`, filter it with `RenderLayers`, or attach a sky directly to a camera for a private background. Use `Environment3` and `EnvironmentVolume3` to fade between skies. Hidden or unloaded skies leave lower layers visible, with `clearColor` behind them.

## Lighting and fog

The renderer resolves lighting and fog independently for each camera on WebGPU and WebGL2. Pair `Light3` with one of these components.

- `DirectionalLight3` uses `Rotation3` for sunlight or fill light.
- `PointLight3` radiates from `Position3` in every direction.
- `SpotLight3` uses `Position3` and `Rotation3` to aim a beam along local negative Z. Its inner and outer half-angles are in radians.

Point lights and spotlights fade with the inverse square of distance and reach zero at their range. Each camera accepts up to eight directional lights and the 64 nearest point lights and spotlights whose ranges intersect its frustum. Attach `RenderLayers` to restrict a light to cameras with a matching layer. Set `Light3.intensity` to zero to disable the light.

Group shared settings on an `Environment3` entity and set its `weight` to `1`. A weather system can fade them in by changing that weight before `renderer.prepare`.

- Pair `AmbientLight3` with `Light3` for uniform illumination. Add `HemisphereLight3` for a separate ground color and `AmbientHorizon3` to control the light on vertical surfaces.
- Add `Fog3` for linear, exponential or squared exponential distance fog. Combine exponential fog with `HeightFog3` for denser air at low elevations.
- Attach `EnvironmentVolume3` and a shape to blend settings as a camera approaches a region. A separate `FogVolume3` entity with a shape describes mist visible from outside its boundary.

For either volume, register `Geometry3` and use an `Aabb3` or a `Position3` with `Sphere3` or `Box3`. Add `Rotation3` to orient a box. A camera blends up to eight distance fog layers in priority order and uses the 16 nearest patches intersecting its frustum.

Camera effects override shared settings. For example, a minimap can use `FogMode.Disabled` while the player sees distance haze. Bounded mist remains visible in both views. See the [environment guide](https://ana73l.github.io/dark-star/plugins/graphics/#environments) for complete examples.

## Shadow settings

`Render` registers one `ShadowSettings3` singleton per world with the `ShadowQuality.Medium` preset. Both WebGL2 and WebGPU draw cascaded shadows for the first active directional light with `LightShadow3` on each camera's layers. Add `ShadowCaster3` to meshes that block the light and `ShadowReceiver3` to surfaces that should show the shadow. A tree can have both tags while the ground only needs to receive shadows.

```ts
import { EntityCommands } from '@dark-star/ecs';
import { DirectionalLight3, Light3, LightShadow3 } from '@dark-star/graphics';
import { Rotation3 } from '@dark-star/transforms3';

await world.execute([EntityCommands], (commands) => {
	commands.spawn([DirectionalLight3, Light3, Rotation3, LightShadow3], (light, rotation, shadow) => {
		light.r = light.g = light.b = 1;
		light.intensity = 3;
		rotation.x = -Math.sin(Math.PI / 8);
		rotation.w = Math.cos(Math.PI / 8);
		shadow.depthBias = 0.00035;
		shadow.normalBias = 0.035;
	});
});
```

The renderer compares each receiver against the nearest surface seen by the light. Increase `depthBias` in normalized depth units or `normalBias` in world units if a surface shades itself in stripes. Too much bias separates a shadow from the object casting it. A light's `mapSize` limits the world setting when positive. Zero inherits the world setting.

| Preset | Map edge (texels) | Cascades | Distance (world units) | Filter |
| --- | ---: | ---: | ---: | --- |
| `Low` | 512 | 1 | 40 | `ShadowFilter.Hard` |
| `Medium` | 1024 | 2 | 80 | `ShadowFilter.PCF2x2` |
| `High` | 2048 | 3 | 150 | `ShadowFilter.PCF3x3` |
| `Ultra` | 4096 | 4 | 250 | `ShadowFilter.PCF5x5` |

Pass `ShadowQuality.Disabled` to start with the medium settings switched off. To choose another starting preset, call `.registerComponent(ShadowSettings3, ShadowQuality.High)` after `.addPlugin(renderer)` on the builder.

```js
import { read, write } from '@dark-star/ecs';
import { ShadowQuality, ShadowSettings3 } from '@dark-star/render';

await world.execute([write(ShadowSettings3)], (shadows) => {
	Object.assign(shadows, ShadowQuality.High);
	shadows.distance = 100;
});

const enabled = await world.execute([read(ShadowSettings3)], (shadows) => shadows.enabled);
```

Changing only `enabled` preserves the custom `distance`, `mapSize`, `cascades` and `filter` values. Applying a preset replaces all five fields. Each camera divides the range from its near plane to the smaller of `distance` and its far plane into up to four cascades. Each map is capped at 4096 texels per edge and the device limit. Setting `enabled` to false releases the maps on the next draw.

The renderer blends neighboring maps over the last third of each intermediate cascade. Only pixels in that overlap sample both maps. With soft shadows, the finer map gradually matches the next map's filter width as the surface approaches the overlap. Shadows fade out over the last quarter of the full shadow range. The receiver offset uses the mesh normal so changes in normal-map detail affect surface lighting without shifting the shadow.

For short views through dense foliage, a single map keeps the same shadow texel size along the path. Set `cascades` to `1` and adjust `mapSize` to suit the shadow distance. Multiple cascades concentrate more detail near the camera, but thin branches can cast different silhouettes in neighboring maps.

All cascades share the same depth range along the light direction. This keeps a tall tree in range as its shadow passes from a distant map to a nearby one. Each map still covers its own section of the view, so nearby shadows retain more detail.

Each cascade checks the camera's render layers and searches toward the light for casters outside the camera view. With a spatial index, the renderer submits these frustums alongside the camera queries. It checks each model's oriented box against the area that can receive its shadow, with a small margin around stationary scenery.

Each cascade chooses a caster's level of detail independently of the visible mesh. Projected LODs use the caster's diameter in shadow texels. For distance LODs, a perspective camera uses the distance where one screen pixel covers the same width as one shadow texel. An orthographic camera uses the midpoint of the cascade's depth range. This keeps the shadow of a stationary tree stable when its visible mesh crosses a distance threshold.

Opaque and alpha-masked surfaces cast shadows. During glTF loading, the renderer prepares mipmaps for masked base color textures that use mip filtering. It adjusts each generated level to keep a similar fraction of texels above the material's alpha cutoff, so thin leaves retain their coverage at a distance. Both the visible surface and its shadow sample those levels. Supplied compressed mipmaps retain their original data.

Blended surfaces do not cast shadows. Other light sources, ambient illumination and emissive materials remain visible in shadow.

Mark stationary casters with `SpatialStatic` from `@dark-star/spatial`. As the camera moves, each cascade keeps its light projection while the visible receivers and their filter taps still fit. The renderer adds newly exposed casters to the existing depth map. Moving beyond that coverage, turning the light or editing a fixed caster can require a full redraw.

Moving and animated casters draw over the stationary shadows so their previous silhouettes disappear when they move. A mixed cascade can use one additional depth layer to preserve the stationary shadows. At four bytes per texel, the primary maps alone take about 1, 8, 48, or 256 MiB per camera from Low through Ultra.

## Backends and models

`Render` tries WebGPU and falls back to WebGL2 if it cannot acquire a WebGPU device or context. Pass `backend: RenderBackend.WebGL2` or `backend: RenderBackend.WebGPU` to select explicitly.

Set `clearColor` to a linear RGB triple with channels between 0 and 1. Chain `.before(renderer.prepare)` on systems that must finish before the renderer captures the scene. When a system queues spawns or removals that should appear in the same frame, commit them before the renderer runs.

Keep the plugin returned by `const renderer = Render({ canvas, profile: true })` and call `renderer.stats(world)` after building the world. The returned object updates each frame. `cpuMilliseconds` measures elapsed time from camera preparation through submission, including worker waits. With profiling enabled, `gpuMilliseconds` reports the latest completed main pass sample when the device supports timer queries. `shadowGpuMilliseconds` reports the depth passes separately and returns zero on frames that skip those passes. `countInstances(assetId)` counts the instances selected for that model across all views after LOD selection.

WebGL2 draws directly to the canvas when the scene can use an opaque pass. When visible primitives need alpha blending, it blends in linear color and stores the result in an sRGB framebuffer. The optional `webglMultiDraw: true` setting groups compatible opaque draws on browsers that expose instanced multi-draw with base offsets. Its performance depends on the graphics driver, so measure it on the target device before enabling it.

Set `opaqueDepthOrder: true` to group opaque batches roughly front to back. This can reduce fragment work in scenes with overlapping opaque geometry. Each batch uses representative instance positions, so depth ordering retains instanced draws for models spread across the scene.

Set `webgpuOcclusion: true` to let WebGPU test opaque batches against a large opaque mesh when one camera covers the full canvas. The renderer skips a batch only when its full projected bounds are behind the recorded depth. When the view and occluder stay stable, WebGPU can reuse that depth for later frames. This works best when many instances share spatially coherent batches behind a large occluder. WebGL2 and camera viewports use CPU visibility tests.

WebGPU uses the maximum 2D texture dimensions reported by the selected adapter. A model whose texture exceeds the active device's limit stays hidden and the renderer reports the upload error. Other models continue to draw.

The renderer loads glTF 2.0 and GLB triangle models, resolves their selected scene's node hierarchy, and batches entities that share a model. The drawing path supports perspective and orthographic cameras, instance transforms and tint, textured metallic-roughness and unlit materials, alpha masks and blending, and directional, point and spot lights. Tint alpha participates in alpha masking and blending according to the material's alpha mode.

Both graphics backends honor glTF sampler mip filters. For `MSFT_texture_dds` textures, the renderer can upload 2D BC1, BC2, and BC3 DDS mip levels directly on devices with BC compression support. Provide a standard glTF image source alongside the DDS source for devices that need a fallback.

Models that reference the same external image URL share the decoded image and compatible GPU texture storage. Each material keeps its sampler settings, and the renderer releases shared storage after the last model using it unloads. Color and data sampling use separate texture allocations. Use a new URL when serving new content while models still reference the original image.

The renderer reads mesh page revisions once per frame. When a whole page lies inside or outside a camera's frustum, the renderer can accept or reject it as a group. Each camera keeps its own visibility, render layers and LOD choices.

At the edges of the view, the renderer tests each mesh's bounding sphere first. When a plane cuts through the sphere, the renderer checks the model's box with the entity's rotation and scale applied. For example, a tall tree can stand entirely outside the view even when its bounding sphere extends across the screen. The box covers all ready LODs and baked animation poses. See [Spatial culling](#spatial-culling) for how cameras select visible instances.

For small workloads, the renderer updates existing instance slots in place. A larger scene can also use this path when cameras stay still and writes consistently touch only a small fraction of the mesh pages. A write to one row marks its entire page as changed, so grouping meshes that move together can reduce extraction work.

Positions use a separate buffer so moving a mesh can leave its other attributes untouched. The renderer chooses the remaining fields from the components used by each model, including its LODs. Opaque materials only need RGB tint, while masks and blending also use alpha. Small batches can share a compatible format with a larger batch. Missing fields use identity rotation, unit scale and white tint.

For larger updates, workers can count visible instances by model and pack them into separate ranges of the CPU buffers used for GPU uploads. New or growing batches use temporary storage until their upload ranges are ready. When every mesh on a visible page uses the same asset and distance LOD, workers can reserve a contiguous range for the whole page. If a page crosses a distance threshold, each mesh selects its own level.

The renderer chooses between incremental updates and parallel packing automatically. Near the crossover it also considers the previous frame's visible instance count, so a narrow view can stay on the incremental path even in a large world. Visibility and LOD selection always use the current camera and mesh data.

Finish changes to mesh components and any explicit structural commits before extraction begins. Both extraction paths remember each camera's previous projected-size selection near a threshold while the same rows occupy the same slots.

When packing in parallel, the renderer places meshes tagged with `SpatialStatic` at the start of each model batch. If the camera and those meshes stay unchanged, only the moving portion needs repacking and uploading. A change to a tagged mesh, its model or the camera refreshes the affected view. Meshes with `Animation` stay in the moving portion because their poses and shadows can change even when their positions are fixed.

Models with identical geometry and compatible vertex layouts share vertex and index storage in both backends. While batches stay stable, WebGPU reuses recorded opaque draws and WebGL2 reuses a sorted draw list.

Assign a different asset ID to `Mesh.asset` to replace an entity's model. Calling `assets.unload(id)` on the asset manager releases the model's graphics resources. Loading the same ID again restores its instances once the renderer prepares it.

## Streaming models

You can assign `Mesh.asset` as soon as the asset has an ID. Start `assets.load(id)` outside the awaited tick path and handle its rejection. The asset manager publishes the decoded model when the load completes. The renderer prepares referenced models over subsequent ticks and draws each one once a compatible pipeline, its geometry, and its textures are ready. WebGPU compiles specialized variants as batches use them. The entity can participate in simulation while its model is still loading.

Await `assets.load(id)` or `assets.preload(ids)` before starting the loop when you want to finish loading and decoding first. GPU preparation still runs during ticks. The upload budget applies between mesh and texture uploads, so a single large upload can exceed it. Unloading cancels queued preparation and releases any GPU resources already created.

For [animated models](#animation), loading samples the selected clips at 30 samples per second by default. Each sample stores three rows of four 32-bit floats per joint or rigid mesh node, or 48 bytes per transform. The model also stores a rest pose, both endpoints of each clip and extra samples at stepped keyframes. The texture supports up to 4,096 × 4,096 texels, subject to the device limit.

WebGPU and WebGL2 interpolate the sampled transforms in the vertex shader for both visible surfaces and shadows. The base model and its generated levels share one animation texture per backend. Each instance supplies two frame addresses and a blend weight. A higher `bakeBones({ fps })` rate improves fast rotations at the cost of more load time and memory.

At upload, the renderer counts how many joints affect each vertex and picks a layout for each primitive at each level of detail. When every vertex follows one joint, its weight is always one, so only the joint index needs storage. Joint data takes 4 bytes per vertex in that layout, 12 bytes for up to two influences, and 24 bytes for three or four. Both the color and shadow passes use the same layout and preserve every nonzero influence.

Morph targets and their weights remain available in the imported data, but the renderer does not animate them.

## Model LODs

When loading a rigid, indexed glTF mesh, the renderer tests a triangle order that groups neighboring faces together so the GPU can reuse transformed vertices. It keeps the new order only when the estimated number of vertex transformations drops. Blended surfaces retain their draw order. The same optimization runs on eligible generated levels, where the renderer reorders joint indices and weights together with the vertices.

### Automatic geometry reduction

Use `.autoLods()` to generate simpler geometry once per loaded asset. The renderer progressively reduces each mesh during loading, then selects an existing level for each camera during rendering. Every instance uses the base `Mesh.asset` ID, and unloading that asset releases the generated levels.

```js
import { mesh, model } from '@dark-star/graphics';

const rover = model('/models/rover.glb')
	.autoLods();
const beacon = mesh()
	.sphere()
	.autoLods(
		{ maxProjectedDiameter: 80, ratio: 0.5 },
		{ maxProjectedDiameter: 24, ratio: 0.1 }
	)
	.build();
```

By default, the renderer targets 50%, 20% and 5% of the original triangle count at projected diameters of 128, 48 and 16 framebuffer pixels. Custom levels accept decreasing pixel diameters or increasing distances in world units. Ratios must decrease and stay between 0 and 1.

For models with at least 512 triangles eligible for simplification, the renderer can collapse edges across attribute seams on opaque surfaces at projected diameters up to 48 pixels. At 16 pixels or less, it gives less weight to differences in normals, UVs and vertex colors. The geometric error limit still applies. Low-poly models, larger projected levels, distance-based levels and materials that use alpha masking or blending keep stricter seam protection.

Open borders stay fixed on opaque, blended and skinned surfaces. On rigid alpha-masked meshes, the reducer can shorten simple outlines and replace groups of tiny cutouts with fewer, larger ones inside the original bounds. This helps distant foliage retain its density, though texture transparency and overlap can change the silhouette. Use explicit LODs for precise control over the result.

These safeguards can leave more triangles than the requested ratio. The renderer skips redundant levels and shares the original materials, textures and node transforms. Use explicit alternatives when a distant model also needs fewer material slots or simpler shading.

For a skinned character, select the clips that define how the mesh moves. Include actions with distinct poses, such as drawing a bow or crouching.

```js
const archer = model('/models/archer.glb')
	.autoLods()
	.bakeBones({ fps: 24 })
	.clips({ idle: 'Idle', walk: 'Walk', draw: 'DrawBow' });
```

At load time, the renderer selects up to four representative poses per skinned primitive. It considers how each vertex moves from its rest pose alongside the shape and appearance of the original surface. Each pose adds three displacement channels regardless of the number of joints. Each remaining vertex keeps its original joint indices and weights. Skinned primitives without a baked animation and primitives with morph targets retain their original geometry.

Generated levels share the original animation samples. An explicit static alternative displays a fixed pose. The renderer skips alternatives with their own baked animations because their joint and frame addresses belong to a different model.

### Explicit alternatives

For a procedural mesh, call `.lods(...levels)` before `.build()`. Imported models accept the same call on `model(url)`. Each level's `model` can be a built mesh or an imported model. Define one list on the root asset. The manager retains its alternatives until the base unloads and no other users remain.

For independent streaming of plain URLs, supply `Render({ canvas, lods })` with simpler models to draw beyond distances measured from the active camera to each entity's position. Keep the base model ID in `Mesh.asset` and load the alternatives through `Assets` as you would any other model. The renderer selects the most distant eligible ready level and falls back to another ready model while assets are loading.

To select levels by screen size, replace each `distance` with `maxProjectedDiameter` in descending order. These thresholds use framebuffer pixels, so camera zoom, entity scale, and viewport resolution affect which model is drawn. The renderer keeps the current level near each threshold to avoid visibly switching back and forth. Each base model uses one threshold type.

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
