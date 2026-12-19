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

Index resources expose a common interface for nearest-entity, radius, axis-aligned bounds, and ray queries. The 3D interface additionally supports frustum queries. Each spatial structure maintains reusable result buffers on its executing ECS thread and grows them as needed. Radius, box, and frustum queries return a `SpatialResultBuffer`, and raycasts that find all intersections return a `RayResultBuffer`.

Bulk queries accept raw column data and an active count. `nearestBatch()` returns one entity ID per input row, while `queryRadii()` and `queryAabbs()` return compressed results in a `SpatialBatchResultBuffer`. Use `offsets[i]` and `offsets[i + 1]` to locate the matches for input query `i`. `queryOverlaps()` returns unique overlapping handle pairs in a `SpatialPairResultBuffer`, excluding pairs of two stationary entries by default. Category masks and disjoint handle ranges support broad-phase collision workloads.

```ts
// Inside a system with the resolved spatial index and bounds columns.
const matches = spatial.queryAabbs(count, bounds);
const pairs = spatial.queryOverlaps();
```

Pass `{ includeStaticPairs: true }` to include overlaps between stationary entries when needed, such as for level validation.

### Page-oriented queries

Page-aware structures can return matches grouped by ECS page through `queryRadiusPages()`, `queryAabbPages()` and `queryFrustumPages()` (3D). A `SpatialPageResultBuffer` identifies matching tables, pages and published membership revisions. Entirely matching pages occupy one entry, and partially matching pages store physical row indices in a compressed row column. This lets systems retrieve their declared component columns through `QueryResult.getPage()` and process rows without individual entity lookups.

```ts
const matches = spatial.queryAabbPages(bounds);

for (let i = 0; i < matches.count; i++) {
	const batch = bodies.getPage(matches.tableIds[i], matches.pageIds[i], matches.membershipRevisions[i]);
	if (!batch) {
		continue;
	}
	const [count, velocity] = batch;
	const x = velocity.x;

	if (matches.wholePages[i]) {
		for (let row = 0; row < count; row++) {
			x[row] += impulse;
		}
	} else {
		for (let j = matches.offsets[i]; j < matches.offsets[i + 1]; j++) {
			x[matches.rows[j]] += impulse;
		}
	}
}
```

Here, `bodies` is a query parameter selecting writable velocity columns. Consume results before the index is rebuilt or the source membership changes. Page result buffers use the same automatic storage growth, optional explicit destinations and disposal behavior as other query buffers.

### Result lifetime

Consume the returned results before another query on the same index instance can reuse their buffer. Resolve handles with `getEntity()` while the result revision matches the index revision. To retain independent results, supply a reusable output buffer as the final query argument. Create private reusable buffers with the `SystemLocal()` system parameter. Initial capacities are optional. The buffer grows geometrically and retains its capacity for later queries.

```ts
import { SystemLocal } from '@dark-star/ecs';
import { SpatialBatchResultBuffer } from '@dark-star/spatial';

const RetainedBatch = SystemLocal(() => new SpatialBatchResultBuffer(256, 4096));
```

Include `RetainedBatch` in the system's parameter list. Pass the resolved buffer to `spatial.queryAabbs(count, bounds, undefined, retained)`. The factory reserves room for 256 input queries and 4,096 total matches per system on each executing thread. Both capacities can grow automatically. Use a resource factory for buffers needed by several systems or one-off world callbacks.

Result buffers implement `Disposable` and release retained capacity during world disposal when created as local parameters or registered as resources. Standalone buffers can be disposed explicitly with `dispose()` or the disposable protocol.

## Spatial structure implementations

A structure receives its thread-local source views and configuration in its constructor. The spatial plugin runs its prepare, collect, merge, build, and finish stages through ECS systems. Collection and build use resource partitions to distribute work across ECS workers. Implementations publish shared storage and partition changes through the resource change hooks and manage their storage through the resource lifecycle.

Use `SpatialQueryBuffers` on each structure instance to manage reusable default destinations for queries. An explicit output argument takes precedence over the structure's default buffer. Reset the selected buffer to the current index revision before writing results and return that buffer. Dispose the owned buffer collection in the structure's disposal hook.

For page-oriented queries, retain source table IDs, page IDs, physical row indices and membership revisions with the published index. Group matching rows by their original ECS page, and set the whole-page flag only when every active row satisfies the query and category filter. Use `SpatialQueryBuffers.pages` as the reusable default destination, reserving page and row capacity independently. Sources without page metadata cannot produce page-oriented results and implementations should report this when those queries are requested.

Whole-page query sources expose `rows.moving.pages` and `rows.stationary.pages`. Each active page has stable table and page IDs, raw column views, and separate revisions for membership, bounds, and categories. Accessing the page collection on main activates revision tracking. Access it during initialization or preparation before collecting changed pages on workers. Backends can cache completed revisions to collect only changed pages, and workers can retrieve pages directly with `pages.get(tableId, pageId)`. Custom iterable sources may omit page metadata.

The ECS schedules active collection and build partitions automatically, skipping empty collections and executing single-job stages locally. Backends can retain the published revision while the index remains valid. Query consumers should order their systems after the index's `rebuild` system.

## License

[Apache-2.0](./LICENSE)
