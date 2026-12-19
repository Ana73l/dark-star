import type { EntityId, ResourceChanges, ResourceLifecycle } from '@dark-star/ecs';

import type { SpatialMaintenance } from '../spatial-maintenance';
import type { RayHit, RayResults, SpatialBatchResults, SpatialPairQuery, SpatialPairResults, SpatialResults } from '../query-results';
import type { SpatialRows } from '../index-sources/spatial-source';

import type { Bounds3, Bounds3Columns, Radius3Columns } from './bounds3';
import type { Ray3 } from './ray3';

/**
 * Read interface common to all 3D spatial structures.
 *
 * @remarks Queries test the published, world-space bounds. Category masks are
 * optional and default to all categories. Multi-result queries reset the
 * supplied result storage to the current revision, append each matching
 * handle once, and return the resulting count. Results are unordered unless
 * the implementation documents a stronger ordering guarantee.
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
	 * @param out - Reusable destination for matching handles.
	 * @param mask - Categories to include.
	 * @returns The number of matching handles.
	 */
	queryRadius(x: number, y: number, z: number, radius: number, out: SpatialResults, mask?: number): number;

	/**
	 * Finds all indexed bounds overlapping an axis-aligned box.
	 *
	 * @param bounds - Query box in world coordinates.
	 * @param out - Reusable destination for matching handles.
	 * @param mask - Categories to include.
	 * @returns The number of matching handles.
	 */
	queryAabb(bounds: Bounds3, out: SpatialResults, mask?: number): number;

	/**
	 * Resolves the nearest indexed entity for each search center in a batch.
	 * @remarks The first `count` entries of each input column are active. Write
	 * one full entity ID per query to the caller's buffer, using `NIL_ID` for
	 * misses. A scalar mask applies to all queries, and a column supplies
	 * independent masks. Omitted masks include all categories.
	 */
	nearestBatch(count: number, searches: Radius3Columns, out: BigUint64Array, masks?: number | ArrayLike<number>): void;

	/**
	 * Queries multiple search radii in a single operation.
	 * @remarks Write the matches into the reusable compressed result buffer,
	 * preserving the input query order. Each query matches a handle at most
	 * once. A scalar mask applies to all queries, and a column supplies masks
	 * per query. Returns the total number of matching handles.
	 */
	queryRadii(count: number, searches: Radius3Columns, out: SpatialBatchResults, masks?: number | ArrayLike<number>): number;

	/**
	 * Queries multiple axis-aligned bounds using contiguous input columns.
	 * @remarks Write results in input query order using the same compressed
	 * layout and mask rules as `queryRadii`. Backends may share traversal or
	 * lookup work across several queries. Returns the total match count.
	 */
	queryAabbs(count: number, bounds: Bounds3Columns, out: SpatialBatchResults, masks?: number | ArrayLike<number>): number;

	/**
	 * Enumerates unique unordered pairs whose published bounds overlap.
	 * @remarks Write each pair once, with the smaller handle first, and exclude
	 * self-pairs. The handle range in the options applies only to the smaller
	 * handle so concurrent queries over disjoint ranges cannot duplicate a
	 * pair. Category and stationary-pair filters are applied during enumeration.
	 * Returns the number of overlapping pairs written.
	 */
	queryPairs(out: SpatialPairResults, options?: SpatialPairQuery): number;

	/**
	 * Finds indexed bounds intersecting a convex viewing frustum.
	 *
	 * @remarks The six planes are supplied as 24 consecutive numbers in
	 * `(nx, ny, nz, d)` order. The inside half-space satisfies
	 * `nx * x + ny * y + nz * z + d >= 0` for each plane.
	 * @param planes - Six inward-facing world-space frustum planes.
	 * @param out - Reusable destination for matching handles.
	 * @param mask - Categories to include.
	 * @returns The number of matching handles.
	 */
	queryFrustum(planes: ArrayLike<number>, out: SpatialResults, mask?: number): number;

	/**
	 * Finds the closest intersection of a ray with indexed bounds.
	 *
	 * @param ray - Origin, normalized direction, and maximum distance.
	 * @param out - Destination for the closest handle and intersection distance.
	 * @param mask - Categories to include.
	 * @returns True if an intersection was found.
	 */
	raycast(ray: Ray3, out: RayHit, mask?: number): boolean;

	/**
	 * Finds all indexed bounds intersected by a ray.
	 *
	 * @param ray - Origin, normalized direction, and maximum distance.
	 * @param out - Reusable destination for handles and intersection distances.
	 * @param mask - Categories to include.
	 * @returns The number of intersections.
	 */
	raycastAll(ray: Ray3, out: RayResults, mask?: number): number;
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
 * thread's views.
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
