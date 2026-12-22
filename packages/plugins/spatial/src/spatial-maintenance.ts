import type { ResourcePartitions } from '@dark-star/ecs';

/**
 * Region of source data assigned to one invocation of the collection system.
 *
 * @remarks Implementations may assign ECS pages, ranges, or other disjoint
 * units of work. Concurrent invocations must have independent writable storage.
 */
export interface SpatialCollectPartition {
	/** Collects or updates the indexed entries belonging to this region. */
	collect(): void | Promise<void>;
}

/**
 * Region of spatial index storage assigned to one invocation of the build system.
 *
 * @remarks Implementations choose the subdivision appropriate to their data
 * structure. Concurrent invocations must have independent writable storage.
 */
export interface SpatialBuildPartition {
	/** Builds or updates the index data belonging to this region. */
	build(): void | Promise<void>;
}

/**
 * Maintenance stages invoked by the spatial index's registered ECS systems.
 *
 * @remarks
 * Each rebuild runs prepare, collect, merge, build, and finish in order. Prepare,
 * merge, and finish run on main. Collection and build distribute resource
 * partitions across the available threads. Single-threaded worlds execute the
 * same stages locally. Implementations choose their own storage and partition
 * layout. An empty partition collection produces no invocations. Implementations
 * must publish changes to worker-local views through their resource
 * change hooks whenever shared storage or partition mappings change.
 */
export interface SpatialMaintenance {
	/**
	 * Revision of the currently published index. Advance it whenever publication
	 * invalidates handles returned by earlier queries.
	 */
	readonly revision: number;
	/**
	 * Collection work prepared for the current rebuild. Its length and index
	 * mapping must agree across threads until collection completes.
	 */
	readonly collectPartitions: ResourcePartitions<SpatialCollectPartition>;
	/**
	 * Build work prepared for the current rebuild. Its length and index
	 * mapping must agree across threads until building completes.
	 */
	readonly buildPartitions: ResourcePartitions<SpatialBuildPartition>;
	/**
	 * Prepares collection work on main. Account for changes to source membership,
	 * bounds, shared storage, and world-local source views.
	 * @param workers - Available ECS execution threads, one for local execution.
	 */
	prepare(workers?: number): void | Promise<void>;
	/**
	 * Combines completed collection work and prepares the build partitions on main.
	 */
	merge(): void | Promise<void>;
	/**
	 * Publishes the completed index on main after all build work finishes.
	 * Update its revision and any resource changes needed by worker readers.
	 */
	finish(): void | Promise<void>;
}
