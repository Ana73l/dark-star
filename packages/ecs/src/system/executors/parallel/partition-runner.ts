import { assert, isPromiseLike } from '@dark-star/misc';
import { SingletonComponent } from '@dark-star/entities';

import { AccessType, isAccess } from '../../../access';
import { ResourceDescriptor } from '../../../resource';
import { resourcePartitionOf } from '../../../resource/resource-partition';
import type { ResourcePartition, ResourcePartitions } from '../../../resource/resource-partition';
import type { WorldContext } from '../../../world/world';

import { QueryResult, RelationshipQueryResult } from '../../../query/query-result';

import { isComponentAccess } from '../../component-access';
import { resolveParams } from '../../resolve-params';
import type { ResolveParamsOptions } from '../../resolve-params';
import { QuerySystem } from '../../system';
import type { System } from '../../system';
import type { SystemParameterBindings } from '../../system-parameter-bindings';
import { parametersConflict } from '../../system-schedule';

/** @internal Largest resource partition count representable by the worker job counters. */
const MAX_PARTITION_COUNT = 0x7fff_ffff;

/**
 * @internal
 * Resolves ordinary parameters and binds any resource partition to its local instance.
 *
 * @remarks
 * Executor construction validates that the system has a single partition source and
 * that a worker-capable resource system accesses stable data outside its region. The
 * region's argument slot stays empty until the runner binds a job.
 *
 * @param system - Registered system with its declared parameter list.
 * @param world - Main or worker world used to resolve local instances.
 * @param options - Parameter validation used by the calling executor.
 * @param systemId - Registration index used to bind shared change-query checkpoints.
 * @param bindings - System-owned local values and schema state bindings.
 * @returns Resolved arguments, change-query participation, and an optional partition runner.
 * @throws If sources are mixed, the parent resource is unregistered, or another
 * parameter would access writable storage outside the region.
 */
export const resolveSystem = (
	system: System,
	world: WorldContext,
	options?: ResolveParamsOptions<WorldContext>,
	systemId = -1,
	bindings?: SystemParameterBindings
) => {
    let partition: ResourcePartition | undefined;
    let partitionIndex = -1;
    for (let index = 0; index < system.params.length; index++) {
        const candidate = resourcePartitionOf(system.params[index]);
        if (candidate) {
            assert(!partition && !(system instanceof QuerySystem), 'A system can have only one partition source');

            partition = candidate;
            partitionIndex = index;
        }
    }

    if (partition && system.canRunInWorker) {
        const partitionParameter = system.params[partitionIndex];
        for (let index = 0; index < system.params.length; index++) {
            if (index === partitionIndex) {
                continue;
            }

            const parameter = system.params[index];
            const accessor = isAccess(parameter);
            const target = accessor ? parameter.target : parameter;
            assert(
                !(
                    (target instanceof ResourceDescriptor || target instanceof SingletonComponent) &&
                    (!accessor || parameter.access === AccessType.Write)
                ) &&
                    !(isComponentAccess(target) && target.writes.size > 0) &&
                    !parametersConflict(partitionParameter, parameter),
                'Parallel resource partitions require stable inputs outside their partition'
            );
        }
    }

	const params = resolveParams(system.params, world, {
		...options,
		skipIndex: partition ? partitionIndex : options?.skipIndex,
		system: bindings ? { bindings, id: systemId } : options?.system
	});
	let observesChanges = false;
	if (systemId >= 0) {
		for (const param of params) {
			if ((param instanceof QueryResult || param instanceof RelationshipQueryResult) && param.pageChanges) {
				param.pageChanges.bind(systemId);
				observesChanges = true;
			}
		}
	}

	if (!partition) {
		return { params, observesChanges };
	}

    const instance = partition.resource.resolve(world);
    return { params, observesChanges, partitions: new PartitionRunner(system.fn, params, partitionIndex, partition, instance) };
};

/**
 * @internal
 * Runs a resource system against one indexed region at a time on the current thread.
 *
 * @remarks
 * The runner retains the local resource instance for the lifetime of the executor and
 * refreshes the collection per run. It reuses the resolved arguments and replaces only
 * the partition slot. Executors await a pending callback before reusing that slot.
 */
export class PartitionRunner {
    /**
     * @private
     *
     * Invokes the system with the arguments bound for one region.
     *
     * @param params - Resolved system arguments including the selected region.
     * @returns Completion of the invocation.
     */
    readonly #invoke: (...params: unknown[]) => void | Promise<void>;
    /**
     * @private
     *
     * System parameter declarations or bound arguments in order.
     */
    readonly #params: unknown[];
    /**
     * @private
     *
     * Callback argument slot replaced with the region selected for each invocation.
     */
    readonly #parameterIndex: number;
    /**
     * @private
     *
     * Registered descriptor being resolved or configured.
     */
    readonly #descriptor: ResourcePartition;
    /**
     * @private
     *
     * World-local resource instance from which region collections are resolved.
     */
    readonly #instance: unknown;
    /**
     * @private
     *
     * The indexed collection of available regions.
     */
    #collection!: ResourcePartitions<unknown>;
    /**
     * @private
     *
     * Version used to distinguish the current publication or cache contents.
     */
    #epoch: number | undefined;
    /**
     * @private
     *
     * Number of entries in the active range.
     */
    #count = 0;

    /**
     * Binds the system callback to its resolved arguments and local resource instance.
     *
     * @param invoke - System callback invoked for each region.
     * @param params - Reusable argument array in declaration order.
     * @param parameterIndex - Argument slot for the resource region.
     * @param descriptor - Partition selector for the local instance.
     * @param instance - Resolved parent resource in the current world.
     */
    constructor(
        invoke: (...params: unknown[]) => void | Promise<void>,
        params: unknown[],
        parameterIndex: number,
        descriptor: ResourcePartition,
        instance: unknown
    ) {
        this.#invoke = invoke;
        this.#params = params;
        this.#parameterIndex = parameterIndex;
        this.#descriptor = descriptor;
        this.#instance = instance;
    }

    /**
     * Number of regions captured during the most recent preparation on this thread.
     *
     * @returns The number of regions in the prepared collection.
     */
    public get count(): number {
        return this.#count;
    }

    /**
     * Captures the active collection and length for a single execution.
     *
     * @returns The number of regions available to plan jobs for.
     * @throws If the length is outside the range of a signed 32-bit queue index.
     */
    public prepare(): number {
        const collection = this.#descriptor.getPartitions(this.#instance);
        const count = collection.length;
		assert(Number.isInteger(count) && count >= 0 && count <= MAX_PARTITION_COUNT, 'Invalid resource partition count');

        this.#collection = collection;
        this.#count = count;
        return count;
    }

    /**
     * Runs the current collection in index order on the calling thread.
     *
     * @returns A promise that settles after every region callback completes.
     */
    public async runAll(): Promise<void> {
        const count = this.prepare();
        for (let index = 0; index < count; index++) {
            const result = this.run(index);
            if (isPromiseLike(result)) {
                await result;
            }
        }
    }

    /**
     * Binds the worker's collection on its first claim for the given publication.
     *
     * @param index - Region index stored in the shared queue job.
     * @param epoch - Publication number for the current queue submission.
     * @returns The callback's result for this region.
     */
    public runQueued(index: number, epoch: number): void | Promise<void> {
        if (this.#epoch !== epoch) {
            this.prepare();
            this.#epoch = epoch;
        }

        return this.run(index);
    }

    /**
     * Invokes the system for one region of the prepared collection.
     *
     * @param index - Active region index for this invocation.
     * @returns The callback's result for this region.
     * @throws If the collection has no region at the requested index.
     */
    public run(index: number): void | Promise<void> {
        const region = this.#collection.at(index);
        assert(region !== undefined, 'Resource partition is missing from the current collection');

        this.#params[this.#parameterIndex] = region;
        const invoke = this.#invoke;
        return invoke(...this.#params);
    }
}
