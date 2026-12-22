import type { EntityId, ResourceChanges, ResourceLifecycle } from '@dark-star/ecs';

import type { SpatialMaintenance } from '../spatial-maintenance';
import type {
	RayHit, RayResultBuffer, SpatialBatchResultBuffer, SpatialEntityColumn,
	SpatialPageResultBuffer, SpatialPairQuery, SpatialPairResultBuffer, SpatialResultBuffer
} from '../query-results';
import type { SpatialQueryMasks } from '../spatial-category';
import type { SpatialRows } from '../index-sources/spatial-source';

import type { Bounds3, Bounds3Columns, Radius3Columns } from './bounds3';
import type { Ray3 } from './ray3';

/**
 * Read interface common to all 3D spatial structures.
 *
 * @remarks Queries test the published, world-space bounds. Category masks are
 * optional and default to all categories. Queries that return a result buffer
 * reset it to the current index revision and return the populated buffer.
 * Each structure instance owns reusable default buffers that grow on demand.
 * Consume the active results before another query on the same instance can
 * overwrite them. Supply an explicit output buffer to retain independent
 * results, and resolve handles while their index revision is current.
 * Results are unordered unless the implementation documents a stronger guarantee.
 */
export interface SpatialQueries3 {
	/** Number of entities in the published index. */
	readonly count: number;

	/**
	 * Resolves a handle from the current revision to its ECS entity ID.
	 *
	 * @param handle - Index-local handle from a query result.
	 * @returns The entity ID, or `NIL_ID` for an invalid handle.
	 */
	getEntity(handle: number): EntityId;

	/**
	 * Finds the indexed bounds closest to a point within a search radius.
	 *
	 * @param x - X coordinate of the search center.
	 * @param y - Y coordinate of the search center.
	 * @param z - Z coordinate of the search center.
	 * @param radius - Nonnegative search distance in world units.
	 * @param mask - Categories to include.
	 * @returns The closest entity ID, or `NIL_ID` when no bounds match.
	 */
	nearest(x: number, y: number, z: number, radius: number, mask?: number): EntityId;

	/**
	 * Finds all indexed bounds intersecting a sphere.
	 *
	 * @param x - X coordinate of the sphere's center.
	 * @param y - Y coordinate of the sphere's center.
	 * @param z - Z coordinate of the sphere's center.
	 * @param radius - Nonnegative sphere radius.
	 * @param mask - Categories to include.
	 * @param out - Optional independent destination for matching handles.
	 * @returns The populated result buffer.
	 */
	queryRadius(x: number, y: number, z: number, radius: number, mask?: number, out?: SpatialResultBuffer): SpatialResultBuffer;

	/**
	 * Finds all indexed bounds overlapping an axis-aligned box.
	 *
	 * @param bounds - Query box in world coordinates.
	 * @param mask - Categories to include.
	 * @param out - Optional independent destination for matching handles.
	 * @returns The populated result buffer.
	 */
	queryAabb(bounds: Bounds3, mask?: number, out?: SpatialResultBuffer): SpatialResultBuffer;

	/**
	 * Finds sphere intersections grouped by their source ECS pages.
	 *
	 * @remarks Emit each matching page once. A whole-page result is valid only
	 * when every active row satisfies the radius and category filter. Partial
	 * results contain unique physical row indices at the published membership
	 * revision. Requires a page-aware source.
	 *
	 * @param x - X coordinate of the sphere's center.
	 * @param y - Y coordinate of the sphere's center.
	 * @param z - Z coordinate of the sphere's center.
	 * @param radius - Nonnegative sphere radius.
	 * @param mask - Categories to include.
	 * @param out - Optional independent destination for matching pages.
	 * @returns The populated page result buffer.
	 * @throws If the configured source does not expose page identities and membership revisions.
	 */
	queryRadiusPages(x: number, y: number, z: number, radius: number, mask?: number, out?: SpatialPageResultBuffer): SpatialPageResultBuffer;

	/**
	 * Finds overlapping boxes grouped by their source ECS pages.
	 *
	 * @remarks Uses the same whole-page, partial-row and category semantics as
	 * {@link SpatialQueries3.queryRadiusPages}. Requires a page-aware source.
	 *
	 * @param bounds - Query box in world coordinates.
	 * @param mask - Categories to include.
	 * @param out - Optional independent destination for matching pages.
	 * @returns The populated page result buffer.
	 * @throws If the configured source does not expose page identities and membership revisions.
	 */
	queryAabbPages(bounds: Bounds3, mask?: number, out?: SpatialPageResultBuffer): SpatialPageResultBuffer;

	/**
	 * Resolves the nearest indexed entity for each search center in a batch.
	 * @remarks The first `count` entries of each input column are active. Write
	 * one full entity ID per query, using `NIL_ID` for misses. When no output
	 * is supplied, the structure reuses a BigUint64Array with at least
	 * `count` entries. The first `count` entries are the active results.
	 * A supplied output column receives the IDs directly.
	 *
	 * @param count - Number of active input rows.
	 * @param searches - Search centers and radii in input row order.
	 * @param masks - Optional scalar mask or per-row category masks.
	 * @param out - Optional writable column with room for all requested IDs.
	 * @returns The populated entity ID column.
	 */
	nearestBatch(count: number, searches: Radius3Columns, masks?: SpatialQueryMasks, out?: SpatialEntityColumn): SpatialEntityColumn;

	/**
	 * Queries multiple search radii in a single operation.
	 * @remarks Matches occupy the compressed result buffer in input query
	 * order. Each query matches a handle at most once.
	 *
	 * @param count - Number of active input rows.
	 * @param searches - Search centers and radii in input row order.
	 * @param masks - Optional scalar mask or per-row category masks.
	 * @param out - Optional independent destination for the batch results.
	 * @returns The populated batch result buffer.
	 */
	queryRadii(count: number, searches: Radius3Columns, masks?: SpatialQueryMasks, out?: SpatialBatchResultBuffer): SpatialBatchResultBuffer;

	/**
	 * Queries multiple axis-aligned bounds using contiguous input columns.
	 * @remarks Write results in input query order using the same compressed
	 * layout and mask rules as `queryRadii`. Backends may share traversal or
	 * lookup work across several queries.
	 *
	 * @param count - Number of active input rows.
	 * @param bounds - Query bounds in input row order.
	 * @param masks - Optional scalar mask or per-row category masks.
	 * @param out - Optional independent destination for the batch results.
	 * @returns The populated batch result buffer.
	 */
	queryAabbs(count: number, bounds: Bounds3Columns, masks?: SpatialQueryMasks, out?: SpatialBatchResultBuffer): SpatialBatchResultBuffer;

	/**
	 * Enumerates unique unordered pairs whose published bounds overlap.
	 * @remarks Write each pair once, with the smaller handle first, and exclude
	 * self-pairs. The handle range in the options applies only to the smaller
	 * handle so concurrent queries over disjoint ranges cannot duplicate a
	 * pair. By default, each pair has at least one moving entry. Set
	 * `includeStaticPairs` to true to include overlapping stationary pairs.
	 * Category and handle-range filters are applied during enumeration.
	 *
	 * @param options - Optional category, stationary-pair, and handle-range filters.
	 * @param out - Optional independent destination for overlapping pairs.
	 * @returns The populated pair result buffer.
	 */
	queryOverlaps(options?: SpatialPairQuery, out?: SpatialPairResultBuffer): SpatialPairResultBuffer;

	/**
	 * Finds indexed bounds intersecting a convex viewing frustum.
	 *
	 * @remarks The six planes are supplied as 24 consecutive numbers in
	 * `(nx, ny, nz, d)` order. The inside half-space satisfies
	 * `nx * x + ny * y + nz * z + d >= 0` for each plane.
	 * @param planes - Six inward-facing world-space frustum planes.
	 * @param mask - Categories to include.
	 * @param out - Optional independent destination for matching handles.
	 * @returns The populated result buffer.
	 */
	queryFrustum(planes: ArrayLike<number>, mask?: number, out?: SpatialResultBuffer): SpatialResultBuffer;

	/**
	 * Finds bounds intersecting a viewing frustum, grouped by source ECS page.
	 *
	 * @remarks Plane layout and half-space semantics match
	 * {@link SpatialQueries3.queryFrustum}. Emit an entire page when every active
	 * row satisfies the frustum and category mask, or its matching physical
	 * row indices otherwise. Requires a page-aware source. For consumers such
	 * as the renderer, call `out.coverPage?.(tableId, pageId, count, membership)`
	 * immediately before each eligible page's result slot, including misses.
	 * Skip this call if any row is unindexed or excluded by category.
	 *
	 * @param planes - Six inward-facing world-space frustum planes.
	 * @param mask - Categories to include.
	 * @param out - Optional independent destination for matching pages.
	 * @returns The populated page result buffer.
	 * @throws If the configured source does not expose page identities and membership revisions.
	 */
	queryFrustumPages(planes: ArrayLike<number>, mask?: number, out?: SpatialPageResultBuffer): SpatialPageResultBuffer;

	/**
	 * Finds the closest intersection of a ray with indexed bounds.
	 *
	 * @param ray - Origin, normalized direction, and maximum distance.
	 * @param mask - Categories to include.
	 * @param out - Optional independent destination for the closest intersection.
	 * @returns The closest hit, or undefined when no intersection was found.
	 */
	raycast(ray: Ray3, mask?: number, out?: RayHit): RayHit | undefined;

	/**
	 * Finds all indexed bounds intersected by a ray.
	 *
	 * @param ray - Origin, normalized direction, and maximum distance.
	 * @param mask - Categories to include.
	 * @param out - Optional independent destination for handles and distances.
	 * @returns The populated ray result buffer.
	 */
	raycastAll(ray: Ray3, mask?: number, out?: RayResultBuffer): RayResultBuffer;
}

/**
 * Runtime interface for accessing and maintaining a 3D spatial index.
 */
export type SpatialRuntime3 = SpatialQueries3 & SpatialMaintenance;

/**
 * Contract implemented by a worker-capable 3D spatial structure.
 *
 * @remarks Each ECS thread constructs its own instance. Shared memory may
 * be allocated during main-world initialization, then distributed through
 * the resource change hooks. Queries and maintenance operate on the current
 * thread's views. Use a thread-local collection of reusable query buffers,
 * such as `SpatialQueryBuffers`, for outputs omitted by the caller. Release
 * the owned buffers in the resource's disposal hook.
 * @typeParam TChanges - Payload used to synchronize the structure between threads.
 */
export interface SpatialStructure3<TChanges = unknown>
	extends SpatialQueries3, SpatialMaintenance, ResourceLifecycle, ResourceChanges<TChanges> {}

/**
 * Constructor accepted by the 3D spatial plugin and index factory.
 *
 * @typeParam TOptions - Implementation-specific configuration.
 * @typeParam TChanges - Resource synchronization payload.
 * @param rows - Thread-local moving and stationary bounds sources.
 * @param options - Configuration supplied by the index factory.
 */
export type SpatialStructureClass3<TOptions, TChanges> = new (
	rows: SpatialRows<Bounds3Columns>,
	options: TOptions
) => SpatialStructure3<TChanges>;
