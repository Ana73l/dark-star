# @dark-star/spatial

Shared spatial components, query interfaces, and parallel index maintenance for [`@dark-star/ecs`](https://github.com/Ana73l/dark-star). Integrate a 2D or 3D spatial structure with ECS systems for collision detection, visibility, raycasts, and proximity searches in games and simulations.

## Install

Add the plugin to a project that already uses `@dark-star/ecs`.

```sh
npm install @dark-star/spatial
```

```sh
pnpm add @dark-star/spatial
```

## Usage

`Spatial2` and `Spatial3` register the shared bounds components and the maintenance systems for an index. Supply a class implementing `SpatialStructure2` or `SpatialStructure3`. The package provides the integration contract for spatial structure implementations.

```ts
import { createWorld, read, system } from '@dark-star/ecs';
import { Spatial3, SpatialIndex3 } from '@dark-star/spatial';
import { MySpatialStructure3 } from './my-spatial-structure';

const findNearby = system([read(SpatialIndex3)], (spatial) => {
	const entity = spatial.nearest(0, 0, 0, 50);
	// Use the nearest entity ID.
})
	.after(SpatialIndex3.rebuild);

const world = await createWorld()
	.addPlugin(Spatial3(MySpatialStructure3, { cellSize: 16 }))
	.registerSystem(findNearby)
	.build();
```

Attach `SpatialBounds3` to entities whose bounds belong in the 3D index. Systems that calculate world-space bounds can order themselves before `SpatialIndex3.prepare`. Query systems can order themselves after `SpatialIndex3.rebuild` to access the published index.

## Components

| Component | Fields | Description |
| --- | --- | --- |
| `SpatialBounds2` | `minX`, `minY`, `maxX`, `maxY` (`f32`) | World-space axis-aligned rectangle. |
| `SpatialBounds3` | `minX`, `minY`, `minZ`, `maxX`, `maxY`, `maxZ` (`f32`) | World-space axis-aligned box. |
| `SpatialCategory` | `mask` (`u32`) | Optional category bits, defaulting to all bits when absent. |
| `SpatialStatic` | Tag | Identifies entities with infrequently changing bounds. |

### Spatial categories

Declare the categories for an index once with `spatialCategories()`. Each name receives a distinct bit in the numeric mask. Use the same declaration across systems and workers.

```ts
import { spatialCategories, addCategory, removeCategory, hasCategory } from '@dark-star/spatial';

export const Categories = spatialCategories('Enemy', 'Building', 'Targetable');
export const Attackable = addCategory(Categories.Enemy, Categories.Building);

let mask = addCategory(Categories.Enemy, Categories.Targetable);
mask = removeCategory(mask, Categories.Targetable);
const isEnemy = hasCategory(mask, Categories.Enemy);
```

The helpers operate on numeric masks and can be used directly on the `mask` column of a `SpatialCategory` query batch. Pass an individual category or a combined mask to a spatial query to include entries whose category masks share a set bit.

## Multiple indexes

Create descriptors with `spatialIndex2()` or `spatialIndex3()` when different systems require independently configured indexes. A single plugin registers their resources and maintenance systems.

```ts
import { createWorld } from '@dark-star/ecs';
import { Spatial3, spatialIndex3 } from '@dark-star/spatial';
import { PhysicsGrid, VisibilityTree } from './spatial-structures';

export const PhysicsSpatial = spatialIndex3(PhysicsGrid, { cellSize: 8 });
export const VisibilitySpatial = spatialIndex3(VisibilityTree);

export default () => createWorld()
	.addPlugin(Spatial3([PhysicsSpatial, VisibilitySpatial]));
```

Both factories also accept a custom source containing worker-resolvable parameters for moving and stationary bounds.

## Spatial queries

Index resources expose a common interface for nearest-entity, radius, axis-aligned bounds, and ray queries. The 3D interface additionally supports frustum queries. `SpatialResults` and `RayResults` provide reusable typed-array buffers for multi-hit queries. Resolve the returned index-local handles with `getEntity()` while the result revision is current.

Bulk queries accept raw column data and an active count. `nearestBatch()` writes full entity IDs to a `BigUint64Array`, while `queryRadii()` and `queryAabbs()` write compressed results to a `SpatialBatchResults` buffer. Use `offsets[i]` and `offsets[i + 1]` to locate the matches for input query `i`. `queryPairs()` writes unique overlapping handle pairs to a `SpatialPairResults` buffer. Category masks, stationary-pair filtering, and disjoint handle ranges support broad-phase collision workloads.

## Spatial structure implementations

A structure receives its thread-local source views and configuration in its constructor. The spatial plugin runs its prepare, collect, merge, build, and finish stages through ECS systems. Collection and build use resource partitions to distribute work across ECS workers. Implementations publish shared storage and partition changes through the resource change hooks and manage their storage through the resource lifecycle.

Whole-page query sources expose `rows.moving.pages` and `rows.stationary.pages`. Each active page has stable table and page IDs, raw column views, and separate revisions for membership, bounds, and categories. Accessing the page collection on main activates revision tracking. Access it during initialization or preparation before collecting changed pages on workers. Backends can cache completed revisions to collect only changed pages, and workers can retrieve pages directly with `pages.get(tableId, pageId)`. Custom iterable sources may omit page metadata.

The ECS schedules active collection and build partitions automatically, skipping empty collections and executing single-job stages locally. Backends can retain the published revision while the index remains valid. Query consumers should order their systems after the index's `rebuild` system.

## License

[Apache-2.0](./LICENSE)
