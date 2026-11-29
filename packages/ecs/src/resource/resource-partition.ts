import { assert } from '@dark-star/misc';

import { AccessType, isAccess, read, write } from '../access';
import type { Access } from '../access';
import type { WorldContext } from '../world/world';

import type { ResourceDescriptor } from './resource';

/**
 * An indexed collection of active resource regions. Arrays satisfy this interface.
 *
 * @remarks
 * Indices range from zero through `length - 1`. The main thread reads `length` when
 * preparing work. Each participating thread resolves its own collection from its local
 * resource instance. The active length and the mapping from indices to regions must
 * agree across threads until the system completes.
 *
 * Keep writes within disjoint regions. Reads may overlap when the shared input stays
 * stable throughout the run. Publish changes to the collection's backing storage before
 * the system runs, using the resource's change hooks where needed.
 *
 * @typeParam TPartition - View of a single region.
 */
export interface ResourcePartitions<TPartition> {
	/**
	 * Number of active regions, as an integer from zero through `0x7fffffff`.
	 * An empty collection produces no invocations.
	 */
	readonly length: number;

	/**
	 * Looks up the region for a job in this thread's resource instance.
	 *
	 * @param index - Zero-based index in the active collection.
	 * @returns The region at the index, or `undefined` for an inactive index.
	 */
	at(index: number): TPartition | undefined;
}

/**
 * A system parameter that yields a single region of a registered resource.
 *
 * @remarks
 * Create this parameter with {@link ResourceDescriptor.partition} and register its parent
 * resource with the world. A resource-backed system uses one partitioned parameter and
 * runs once per active region. Wrap the parameter with `read()` or `write()` to declare
 * access to the parent resource. A bare partition declares write access.
 *
 * Call `.parallel()` to distribute worker-capable access across available threads. The
 * executor binds each region on the thread that claims it. Serial execution walks the
 * same collection in index order.
 *
 * @typeParam TPartition - View received by the system for each region.
 * @typeParam TMainThread - Whether the underlying resource is limited to main.
 */
export class ResourcePartition<TPartition = unknown, TMainThread extends boolean = boolean> {
	/**
	 * Registered descriptor that owns the instance and its scheduling conflicts.
	 */
	public readonly resource: ResourceDescriptor;

	/**
	 * Thread placement inherited from the registered resource.
	 */
	public readonly mainThreadOnly: TMainThread;
	/**
	 * @private
	 *
	 * Selects indexed regions from the local instance for the current run.
	 *
	 * @param instance - World-local resource instance.
	 * @returns The active partition collection.
	 */
	readonly #collection: (instance: any) => ResourcePartitions<TPartition>;
	/**
	 * @private
	 *
	 * Cached read access to the parent resource for conflict checks.
	 */
	readonly #read: Access<ResourceDescriptor>;
	/**
	 * @private
	 *
	 * Cached write access to the parent resource for conflict checks.
	 */
	readonly #write: Access<ResourceDescriptor>;

	/**
	 * @internal
	 * Creates the partition parameter and caches the parent's read and write descriptors
	 * for conflict checks during stage construction.
	 *
	 * @param resource - Registered resource that owns the regions.
	 * @param mainThreadOnly - Thread placement of the parent descriptor.
	 * @param collection - Callback that selects the active collection on the current thread.
	 */
	constructor(
		resource: ResourceDescriptor,
		mainThreadOnly: TMainThread,
		collection: (instance: any) => ResourcePartitions<TPartition>
	) {
		this.resource = resource;
		this.mainThreadOnly = mainThreadOnly;
		this.#collection = collection;
		this.#read = read(resource);
		this.#write = write(resource);
	}

	/**
	 * @internal
	 * Selects the current collection for one system run on this thread.
	 *
	 * @param instance - Local instance of the parent resource.
	 * @returns The collection used to plan or bind that run's jobs.
	 */
	public getPartitions(instance: unknown): ResourcePartitions<TPartition> {
		return this.#collection(instance);
	}

	/**
	 * @internal
	 * Looks up a cached access descriptor for the parent resource.
	 *
	 * @param mode - Access declared for the partition parameter.
	 * @returns Parent descriptor with the same access mode.
	 */
	public access(mode: AccessType): Access<ResourceDescriptor> {
		return mode === AccessType.Read ? this.#read : this.#write;
	}

	/**
	 * Applies the parent resource's conflict rules for a bare partition parameter.
	 *
	 * @param other - System parameter to compare, including an access wrapper when present.
	 * @returns Whether the parent resource conflicts with the other parameter.
	 */
	public conflictsWith(other: unknown): boolean {
		return this.resource.conflictsWith(resourceAccess(other));
	}

	/**
	 * @internal
	 *
	 * Reserves the normal system parameter contract for the result type. The partition
	 * runner binds the actual argument after a job selects a region.
	 *
	 * @param _world - World in which ordinary parameters would resolve.
	 * @throws Always. Partition parameters require an executor and a region index.
	 * @returns Resolution requires an executor-selected region, as described by the error below.
	 */
	public resolve(_world: WorldContext): TPartition {
		assert(false, 'Resource partitions must be resolved by a system executor');
	}
}

/**
 * @internal
 * Finds the partition descriptor in a direct parameter or access wrapper.
 *
 * @param parameter - Value from the system's declared parameter list.
 * @returns The partition descriptor when the parameter supplies regions.
 */
export const resourcePartitionOf = (parameter: unknown): ResourcePartition | undefined => {
	const target = isAccess(parameter) ? parameter.target : parameter;
	return target instanceof ResourcePartition ? target : undefined;
};

/**
 * @internal
 * Normalizes partition accesses before the scheduler compares resource identity.
 *
 * @param parameter - System parameter to compare.
 * @returns A matching parent access for a partition, or the original parameter.
 */
export const resourceAccess = (parameter: unknown): unknown => {
	if (isAccess(parameter)) {
		return parameter.target instanceof ResourcePartition ? parameter.target.access(parameter.access) : parameter;
	}

	return parameter instanceof ResourcePartition ? parameter.resource : parameter;
};
