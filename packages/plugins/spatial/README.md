# @dark-star/spatial

Shared spatial components, query interfaces, and parallel index maintenance for [`@dark-star/ecs`](https://github.com/Ana73l/dark-star). Integrate a 2D or 3D spatial structure with ECS systems for collision detection, visibility, raycasts, and proximity searches in games and simulations.

## Install

Install spatial and its geometry and transform peers alongside `@dark-star/ecs`. The package exports both dimensions. Register the plugins for the dimension the world uses.

```sh
npm install @dark-star/spatial @dark-star/geometry2 @dark-star/geometry3 @dark-star/transforms2 @dark-star/transforms3
```

```sh
pnpm add @dark-star/spatial @dark-star/geometry2 @dark-star/geometry3 @dark-star/transforms2 @dark-star/transforms3
```

## Usage

Register `Geometry2` or `Geometry3` for the default source. Add the corresponding transforms plugin for local shapes. `Spatial2` and `Spatial3` register category masks, the static tag, the index and its maintenance systems. Use the built-in `PackedGrid3` backend for 3D indexing, or supply a custom class implementing `SpatialStructure2` or `SpatialStructure3`.

```ts
import { createWorld, read, system } from '@dark-star/ecs';
import { Geometry3 } from '@dark-star/geometry3';
import { PackedGrid3, Spatial3, SpatialIndex3 } from '@dark-star/spatial';
import { Transforms3 } from '@dark-star/transforms3';

const findNearby = system([read(SpatialIndex3)], (spatial) => {
	const entity = spatial.nearest(0, 0, 0, 50);
	// Use the nearest entity ID.
})
	.after(SpatialIndex3.rebuild);

const world = await createWorld()
	.addPlugin(Transforms3)
	.addPlugin(Geometry3)
	.addPlugin(Spatial3(PackedGrid3, {
		cellSize: 16,
		bounds: { minX: -512, minY: -64, minZ: -512, maxX: 512, maxY: 64, maxZ: 512 }
	}))
	.registerSystem(findNearby)
	.build();
```

Attach `Point3`, `Box3` or `Sphere3` alongside `Position3`. The index derives world bounds during collection, including optional scale and box rotation. For explicit world bounds, attach `Aabb3` from `@dark-star/geometry3`. It takes precedence over local shapes. In 2D, use `Point2`, `Box2` or `Circle2` with `Position2`, or supply `Aabb2` directly.

Both dimensions maintain their indexes in `SpatialPhase`, a child of `Tick`. Movement in `Tick` has no implicit order relative to index maintenance. Order movement and shape updates before `SpatialIndex3.prepare` and query systems after `SpatialIndex3.rebuild` to read the current tick's results.

### PackedGrid3

`PackedGrid3` uses a bounded region of uniform cells and stores entity handles in packed typed arrays. Set `cellSize` to a positive finite number in world units, typically near the size of the objects or the radius of common spatial searches. Set `bounds` to a finite world-space box covering the expected working region. The cell count (and per-partition count storage) grows with its volume. Bounds spanning several cells are indexed in each intersected cell and queries return each matching handle once.

The grid maintains moving and stationary entries independently, collects changed ECS pages in parallel, and reuses its cell memberships when bounds remain in the same cells. Very large bounds and entries outside the grid use a separate list and remain queryable. Choose a region that contains most of the indexed entities. The backend supports every 3D spatial query, including page-oriented frustum queries.

For a custom source of points, pass the same coordinate array for both ends of each axis, such as `minX: x` and `maxX: x`. When every batch in a layer shares its columns this way, the grid stores just three coordinates per row. The default source does this automatically for `Point3`. Explicit `Aabb3` bounds use six independent columns.

## Components

| Component | Fields | Description |
| --- | --- | --- |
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
import { Geometry3 } from '@dark-star/geometry3';
import { PackedGrid3, Spatial3, spatialIndex3 } from '@dark-star/spatial';
import { Transforms3 } from '@dark-star/transforms3';
import { VisibilityTree } from './spatial-structures';

export const PhysicsSpatial = spatialIndex3(PackedGrid3, {
	cellSize: 8,
	bounds: { minX: -512, minY: -64, minZ: -512, maxX: 512, maxY: 64, maxZ: 512 }
});
export const VisibilitySpatial = spatialIndex3(VisibilityTree);

export default () => createWorld()
	.addPlugin(Transforms3)
	.addPlugin(Geometry3)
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

For split-screen views or a minimap, `FrustumQueryBatch3` keeps an independent page result for each view. Register the batch as a worker-capable resource, call `prepare(index, views)` on main after the rebuild, run `query(index)` on each resource partition, then call `finish()` on main. Read `result(i)` before preparing the next batch. `PackedGrid3` schedules large cell queries across workers and reuses unchanged layers when the planes, padding and category mask match.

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

When a consumer visits pages in its own order, reuse a `new FrustumPages3(index)` buffer and call `query(planes, padding)` once per view. Pass six normalized inward-facing planes and the maximum radius around each indexed point. `findPage(tableId, pageId, count, membershipRevision, radius)` returns a result slot for a hit, `-1` for a confirmed miss, or `undefined` when the caller must test the page directly.

Custom backends can report complete coverage in `queryFrustumPages()` by calling `out.coverPage?.(tableId, pageId, count, membershipRevision)` immediately before testing each page, even if the whole page misses. Only report pages where every row is indexed and eligible under the category mask. `PackedGrid3` uses its published category summaries for this check.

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

A structure receives its thread-local source views and configuration in its constructor. The spatial plugin runs its prepare, collect, merge, build, and finish stages through ECS systems. Collection and build use resource partitions to distribute work across ECS workers. `prepare(workers)` receives the number of available execution threads, which allows structures to size their partitions to the world. Implementations publish shared storage and partition changes through the resource change hooks and manage their storage through the resource lifecycle.

Use `SpatialQueryBuffers` on each structure instance to manage reusable default destinations for queries. An explicit output argument takes precedence over the structure's default buffer. Reset the selected buffer to the current index revision before writing results and return that buffer. Dispose the owned buffer collection in the structure's disposal hook.

For page-oriented queries, retain source table IDs, page IDs, physical row indices and membership revisions with the published index. Group matching rows by their original ECS page, and set the whole-page flag only when every active row satisfies the query and category filter. Use `SpatialQueryBuffers.pages` as the reusable default destination, reserving page and row capacity independently. Sources without page metadata cannot produce page-oriented results and implementations should report this when those queries are requested.

Whole-page query sources expose `rows.moving.pages` and `rows.stationary.pages`. Each active page has stable table and page IDs, raw column views, and separate revisions for membership, bounds, and categories. Accessing the page collection on main activates revision tracking. Access it during initialization or preparation before collecting changed pages on workers. Backends can cache completed revisions to collect only changed pages, and workers can retrieve pages directly with `pages.get(tableId, pageId)`. The optional `pages.layoutRevision` changes when the populated page layout changes, allowing backends to reuse their page and partition ranges. Custom iterable sources may omit page metadata.

The ECS schedules active collection and build partitions automatically, skipping empty collections and executing single-job stages locally. Backends can retain the published revision while the index remains valid. Query consumers should order their systems after the index's `rebuild` system.

## License

[Apache-2.0](./LICENSE)
