# @dark-star/render

Render 3D meshes from [`@dark-star/ecs`](https://github.com/Ana73l/dark-star) components. Use shared model IDs, camera and light entities, and instanced draws on WebGPU or WebGL2.

## Install

Install the renderer with its peer dependencies. A project that already uses `@dark-star/ecs` can add the remaining packages together.

```sh
npm install @dark-star/render @dark-star/assets @dark-star/render-components @dark-star/spatial @dark-star/geometry2 @dark-star/geometry3 @dark-star/transforms2 @dark-star/transforms3
```

```sh
pnpm add @dark-star/render @dark-star/assets @dark-star/render-components @dark-star/spatial @dark-star/geometry2 @dark-star/geometry3 @dark-star/transforms2 @dark-star/transforms3
```

Import each component or resource from the package that defines it. The renderer uses `@dark-star/spatial` internally even when the world has no spatial index.

## Usage

Add `AssetsPlugin`, `Transforms3`, and `RenderComponents` in the world bootstrap. `Render({ canvas })` registers the renderer resource and draw system that use them. This example uses a canvas with the ID `game` and a model served at `/assets/rover.glb`.

```js
import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld, EntityCommands, read, resource, write } from '@dark-star/ecs';
import { Render } from '@dark-star/render';
import {
	ActiveCamera, DirectionalLight3, Light3, Mesh, PerspectiveCamera3, RenderComponents
} from '@dark-star/render-components';
import { Position3, Rotation3, Transforms3 } from '@dark-star/transforms3';

const GameAssetIds = resource([Assets], (assets) =>
	assets.register({ rover: '/assets/rover.glb' })
);

const world = await createWorld()
	.addPlugin(AssetsPlugin)
	.addPlugin(Transforms3)
	.addPlugin(RenderComponents)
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

## Spatial culling

`Render({ canvas })` tests mesh pages directly. If gameplay already maintains a 3D index, pass its descriptor to `Render` so all cameras can query the same published data. The renderer never builds a second grid.

```ts
import { AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld } from '@dark-star/ecs';
import { Geometry3 } from '@dark-star/geometry3';
import { Render } from '@dark-star/render';
import { RenderComponents } from '@dark-star/render-components';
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
	.addPlugin(RenderComponents)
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
import { MeshSpatialSource, Render } from '@dark-star/render';
import { RenderComponents } from '@dark-star/render-components';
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
	.addPlugin(RenderComponents)
	.addPlugin(Spatial3([visibility]))
	.addPlugin(Render({ canvas, spatial: visibility }))
	.build();
```

Order mesh movement before `visibility.prepare`. Custom indexes must support `queryFrustumPages()` and expose whole ECS pages for both moving and stationary sources. Implement the [page coverage contract](../spatial/README.md#page-oriented-queries) to let the renderer skip rejected rows. Pages without confirmed coverage use direct sphere tests, so a zero spatial category mask never hides a mesh.

When comparing approaches, include index maintenance in frame timing. Direct tests can be faster when most meshes move each tick.

## Camera viewports

Each entity tagged `ActiveCamera` with a supported projection and transform draws a view. An active camera without `CameraViewport` covers the canvas at order `0`. Add `CameraViewport` to render split-screen views or a minimap. Its rectangle uses fractions of the canvas measured from the top left and is clipped to the canvas. Lower `order` values draw first, and equal values draw in entity ID order. A later view clears its rectangle before drawing if it overlaps an earlier view.

```js
import { EntityCommands } from '@dark-star/ecs';
import { ActiveCamera, CameraViewport, OrthographicCamera3 } from '@dark-star/render-components';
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

## Backends and models

`Render` tries WebGPU and falls back to WebGL2 if it cannot acquire a WebGPU device or context. Pass `backend: RenderBackend.WebGL2` or `backend: RenderBackend.WebGPU` to select explicitly.

WebGL2 draws directly to the canvas when the scene can use an opaque pass. When visible primitives need alpha blending, it blends in linear color and stores the result in an sRGB framebuffer. The optional `webglMultiDraw: true` setting groups compatible opaque draws on browsers that expose instanced multi-draw with base offsets. Its performance depends on the graphics driver, so measure it on the target device before enabling it.

Set `opaqueDepthOrder: true` to group opaque batches roughly front to back. This can reduce fragment work in scenes with overlapping opaque geometry. Each batch uses representative instance positions, so depth ordering retains instanced draws for models spread across the scene.

Set `webgpuOcclusion: true` to let WebGPU test opaque batches against a large opaque mesh when one camera covers the full canvas. The renderer skips a batch only when its full projected bounds are behind the recorded depth. When the view and occluder stay stable, WebGPU can reuse that depth for later frames. This works best when many instances share spatially coherent batches behind a large occluder. WebGL2 and camera viewports use CPU visibility tests.

WebGPU uses the maximum 2D texture dimensions reported by the selected adapter. A model whose texture exceeds the active device's limit stays hidden and the renderer reports the upload error. Other models continue to draw.

The renderer loads glTF 2.0 and GLB triangle models, resolves their selected scene's node hierarchy, and batches entities that share a model. The drawing path supports perspective and orthographic cameras, instance transforms and tint, textured metallic-roughness and unlit materials, alpha masks and blending, and a directional light. Tint alpha participates in alpha masking and blending according to the material's alpha mode.

Both graphics backends honor glTF sampler mip filters. For `MSFT_texture_dds` textures, the renderer can upload 2D BC1, BC2, and BC3 DDS mip levels directly on devices with BC compression support. Provide a standard glTF image source alongside the DDS source for devices that need a fallback.

Models that reference the same external image URL share the decoded image and compatible GPU texture storage. Each material keeps its sampler settings, and the renderer releases shared storage after the last model using it unloads. Color and data sampling use separate texture allocations. Use a new URL when serving new content while models still reference the original image.

The renderer reads mesh page revisions once per frame. When a whole page lies inside or outside a camera's frustum, the renderer can accept or reject it as a group. At the edges, it tests individual mesh spheres against the remaining planes. Each camera keeps its own visibility, render layers and LOD choices. See [Spatial culling](#spatial-culling) for how cameras select visible instances.

For small workloads, the renderer updates existing instance slots in place. A larger scene can also use this path when cameras stay still and writes consistently touch only a small fraction of the mesh pages. A write to one row marks its entire page as changed, so grouping meshes that move together can reduce extraction work.

Positions use a separate buffer so moving a mesh can leave its other attributes untouched. The renderer chooses the remaining fields from the components used by each model, including its LODs. Opaque materials only need RGB tint, while masks and blending also use alpha. Small batches can share a compatible format with a larger batch. Missing fields use identity rotation, unit scale and white tint.

For larger updates, workers can count visible instances by model and pack them into separate ranges of the CPU buffers used for GPU uploads. New or growing batches use temporary storage until their upload ranges are ready. When every mesh on a visible page uses the same asset and distance LOD, workers can reserve a contiguous range for the whole page. If a page crosses a distance threshold, each mesh selects its own level.

The renderer chooses between incremental updates and parallel packing automatically. Near the crossover it also considers the previous frame's visible instance count, so a narrow view can stay on the incremental path even in a large world. Visibility and LOD selection always use the current camera and mesh data.

Finish changes to mesh components and any explicit structural commits before extraction begins. Projected-size LODs keep their existing slots so the renderer can preserve each camera's previous selection near a threshold.

When packing in parallel, the renderer places meshes tagged with `SpatialStatic` at the start of each model batch. If the camera and those meshes stay unchanged, only the moving portion needs repacking and uploading. A change to a tagged mesh, its model or the camera refreshes the affected view.

Models with identical geometry and compatible vertex layouts share vertex and index storage in both backends. While batches stay stable, WebGPU reuses recorded opaque draws and WebGL2 reuses a sorted draw list.

Assign a different asset ID to `Mesh.asset` to replace an entity's model. Calling `assets.unload(id)` on the asset manager releases the model's graphics resources. Loading the same ID again restores its instances once the renderer prepares it.

## Streaming models

You can assign `Mesh.asset` as soon as the asset has an ID. Start `assets.load(id)` outside the awaited tick path and handle its rejection. The asset manager publishes the decoded model when the load completes. The renderer prepares referenced models over subsequent ticks and draws each one once a compatible pipeline, its geometry, and its textures are ready. WebGPU compiles specialized variants as batches use them. The entity can participate in simulation while its model is still loading.

Await `assets.load(id)` or `assets.preload(ids)` before starting the loop when you want to finish loading and decoding first. GPU preparation still runs during ticks. The upload budget applies between mesh and texture uploads, so a single large upload can exceed it. Unloading cancels queued preparation and releases any GPU resources already created.

The importer retains skins, morph targets, and animation clips. This version draws the model's undeformed geometry and authored node transforms. Procedural shapes, animation playback, shadows, reflections, and 2D drawing are future additions.

## Model LODs

Supply simpler models to draw beyond distances measured from the active camera to each entity's position. Keep the base model ID in `Mesh.asset` and load the alternatives through `Assets` as you would any other model. The renderer selects the most distant eligible ready level and falls back to another ready model while assets are loading.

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
