import { assert, isPromiseLike } from '@dark-star/misc';
import type { ReadonlyTable } from '@dark-star/entities';

import { isShardableQuery } from '../query/query-result';
import { JobQueueControlIndex, JobQueueStateFlags, RESOURCE_PARTITION_JOB, WHOLE_SYSTEM_JOB } from '../system/executors/parallel/job-queue';
import { resolveSystem } from '../system/executors/parallel/partition-runner';
import type { PartitionRunner } from '../system/executors/parallel/partition-runner';
import { ShardRunner } from '../system/executors/parallel/shard-tables';
import type { GetShardTable, ShardTableCache } from '../system/executors/parallel/shard-tables';
import { isSystemParameter } from '../system/system-parameter';
import { SystemParameterBindings } from '../system/system-parameter-bindings';

import type { JobQueuePayload, ShardBatchPayload } from './protocol/payloads';
import type { WorkerWorld } from './worker-world';

/**
 * @internal
 *
 * Resolved callback and its ordinary or partitioned worker arguments.
 */
type WorkerSystem = {
	/**
	 * Callback invoked once for this system or one claimed region.
	 *
	 * @param params - Arguments bound for the current invocation.
	 * @returns Completion of the callback, which may be asynchronous.
	 */
	fn: (...params: unknown[]) => void | Promise<void>;
	/**
	 * System parameter declarations or bound arguments in order.
	 */
	params: unknown[];
	/**
	 * Page and row ranges assigned to the parallel work.
	 */
	shards: ShardRunner | null;
	/**
	 * Optional runner that binds a region argument before invoking this system.
	 */
	partitions?: PartitionRunner;
};

/**
 * @internal
 *
 * Sentinel for registration indices without a worker-capable system.
 */
const INVALID_SYSTEM_INDEX = 0xffff;

/**
 * @internal
 *
 * Checks that a worker does not resolve a main-thread-only parameter.
 *
 * @throws If the parameter requires the main thread.
 * @param param - Parameter declaration to validate.
 */
const assertWorkerSupportedParameter = (param: unknown): void => {
	if (isSystemParameter(param) && param.mainThreadOnly) {
		assert(false, 'Main-thread-only parameters cannot be resolved in worker');
	}
};

/**
 * @internal
 *
 * Binds registered systems to the worker replica and executes assigned work.
 */
export class WorkerExecutor implements Disposable {
	/**
	 * @private
	 *
	 * Maps authoritative registration IDs to compact worker-local system indices.
	 */
	#systemIndexById: Uint16Array;
	/**
	 * @private
	 *
	 * Systems in their world registration order.
	 */
	readonly #systems: WorkerSystem[] = [];
	/**
	 * @private
	 *
	 * Function resolving a table ID in this world.
	 */
	readonly #getTable: GetShardTable;
	/**
	 * @private
	 *
	 * Reusable view cache for shard table and page binding.
	 */
	readonly #shardCache: ShardTableCache = { shardTables: new Map(), shardEpoch: 0 };
	/**
	 * @private
	 *
	 * Recycled arrays of temporary table views leased to shard invocations.
	 */
	readonly #tablePool: ReadonlyTable[][] = [];

	/**
	 * @private
	 *
	 * Worker world that supplies the published revision for each invocation.
	 */
	readonly #world: WorkerWorld;
	/** Owns system-specific state views and worker-local values. */
	readonly #bindings: SystemParameterBindings;

	/**
	 * Resolves worker-capable systems and retains their world registration IDs.
	 *
	 * @param world - Worker context supplying descriptors and their resolved instances.
	 */
	constructor(world: WorkerWorld) {
		this.#world = world;
		this.#getTable = (id) => world.registry.getTable(id);
		const systems = world.systemOrder;
		assert(systems.length < INVALID_SYSTEM_INDEX, 'System count exceeds Uint16 index capacity');
		this.#systemIndexById = new Uint16Array(systems.length);
		this.#systemIndexById.fill(INVALID_SYSTEM_INDEX);

		this.#bindings = world.systemBindings ?? SystemParameterBindings.allocate(systems, false);
		try {
			for (let i = 0; i < systems.length; i++) {
				const system = systems[i];
				if (!system.canRunInWorker) {
					continue;
				}

				this.#systemIndexById[i] = this.#systems.length;
				const fn = system.fn;
				const { params, partitions } = resolveSystem(system, world, { validateParam: assertWorkerSupportedParameter }, i, this.#bindings);
				const query = params[0];
				const shards = !partitions && isShardableQuery(query) ? new ShardRunner(fn, params, query) : null;
				this.#systems.push({ fn, params, shards, partitions });
			}
		} catch (error) {
			try {
				this.#bindings.dispose();
			} catch (disposeError) {
				throw new AggregateError([error, disposeError], 'Worker system binding and disposal failed');
			}
			throw error;
		}
	}

	/**
	 * Runs the worker-local callback associated with a registered system ID.
	 *
	 * @param systemId - Identifier assigned to the system by registration order.
	 * @returns A promise that settles when the invocation completes.
	 */
	public async runSystem(systemId: number): Promise<void> {
		this.#world.events.refreshSharedCounts();
		this.#world.registry.setWriteRevision(this.#world.revisions.current);
		const { fn, params, partitions } = this.#requireSystem(systemId);
		const result = partitions ? partitions.runAll() : fn(...params);
		if (isPromiseLike(result)) {
			await result;
		}
	}

	/**
	 * Runs a worker-local query system over an assigned page batch.
	 *
	 * @param systemId - Identifier assigned to the system by registration order.
	 * @param batch - Page references and row ranges assigned to this invocation.
	 * @returns A promise that settles when the batch completes.
	 */
	public async runSystemBatch(systemId: number, batch: ShardBatchPayload): Promise<void> {
		if (batch.count === 0) {
			return;
		}

		this.#world.events.refreshSharedCounts();
		this.#world.registry.setWriteRevision(this.#world.revisions.current);
		const { shards } = this.#requireSystem(systemId);
		assert(shards, 'Parallel systems require a query selector as the first param');
		const tables = this.#tablePool.pop() ?? [];
		try {
			const result = shards.run(this.#shardCache, batch, batch.start, batch.count, this.#getTable, tables);
			if (isPromiseLike(result)) {
				await result;
			}
		} finally {
			this.#releaseTables(tables);
		}
	}

	/**
	 * @internal
	 * Drains a shared queue publication using this worker's resolved systems.
	 *
	 * @remarks
	 * The worker waits for the epoch, then atomically claims job indices. On its first
	 * resource job for a system in this epoch, it selects the collection from its local
	 * instance. Each claim binds the job's resource region or query pages for one invocation.
	 * Errors signal the queue to stop, and the worker increments the completion counter
	 * when it finishes draining the publication.
	 *
	 * @param queue - Shared header and encoded job columns.
	 * @param epoch - Publication number to wait for.
	 * @returns A promise that settles when this worker has finished its claims.
	 */
	public async runJobQueue(queue: JobQueuePayload, epoch: number): Promise<void> {
		const { control, systemIds, jobEnds } = queue;
		if (!(await waitForEpoch(control, epoch))) {
			return;
		}

		const jobCount = Atomics.load(control, JobQueueControlIndex.JobCount);
		if (jobCount <= 0) {
			Atomics.add(control, JobQueueControlIndex.DoneCount, 1);
			return;
		}

		this.#world.events.refreshSharedCounts();
		this.#world.registry.setWriteRevision(this.#world.revisions.current);
		const tables = this.#tablePool.pop() ?? [];
		try {
			while (true) {
				if ((Atomics.load(control, JobQueueControlIndex.StateFlags) & JobQueueStateFlags.Abort) !== 0) {
					break;
				}

				const jobIndex = Atomics.add(control, JobQueueControlIndex.JobHead, 1);
				if (jobIndex >= jobCount) {
					break;
				}

				const index = this.#systemIndexById[systemIds[jobIndex]];
				const system = this.#systems[index];
				if (!system) {
					continue;
				}

				const { fn, params, shards, partitions } = system;
				const start = jobIndex > 0 ? jobEnds[jobIndex - 1] : 0;
				const tableId = queue.tableIds[start];
				let result: void | Promise<void>;
				if (tableId === WHOLE_SYSTEM_JOB) {
					result = partitions ? partitions.runAll() : fn(...params);
				} else if (tableId === RESOURCE_PARTITION_JOB) {
					assert(partitions, 'Expected a resource partition runner');
					result = partitions.runQueued(queue.pageIds[start], epoch);
				} else {
					result = shards?.run(this.#shardCache, queue, start, jobEnds[jobIndex] - start, this.#getTable, tables);
				}
				if (isPromiseLike(result)) {
					await result;
				}
			}
		} catch (error) {
			Atomics.or(control, JobQueueControlIndex.StateFlags, JobQueueStateFlags.Abort);
			Atomics.notify(control, JobQueueControlIndex.Epoch);
			throw error;
		} finally {
			this.#releaseTables(tables);
			Atomics.add(control, JobQueueControlIndex.DoneCount, 1);
		}
	}

	/**
	 * Releases resolved systems, temporary tables, and the worker ID mapping.
	 */
	public dispose(): void {
		this.#systems.length = 0;
		this.#tablePool.length = 0;
		this.#shardCache.shardTables.clear();
		this.#systemIndexById = new Uint16Array(0);
		this.#bindings.dispose();
	}

	/**
	 * Disposes the executor through the disposable protocol.
	 */
	[Symbol.dispose](): void {
		this.dispose();
	}

	/**
	 * @private
	 *
	 * Looks up a worker-capable system by the ID assigned by main.
	 *
	 * @throws If the ID is out of range or its system cannot run on a worker.
	 * @param id - Global system registration ID.
	 * @returns The resolved worker system.
	 */
	#requireSystem(id: number): WorkerSystem {
		assert(id >= 0 && id < this.#systemIndexById.length, 'System ID is out of range');
		const index = this.#systemIndexById[id];
		assert(index !== INVALID_SYSTEM_INDEX, 'System cannot run in worker');
		return this.#systems[index];
	}

	/**
	 * @private
	 *
	 * Clears a temporary table list and returns it to the worker's pool.
	 *
	 * @param tables - Table list leased for a shard invocation.
	 */
	#releaseTables(tables: ReadonlyTable[]): void {
		tables.length = 0;
		this.#tablePool.push(tables);
	}
}

/**
 * @internal
 *
 * Waits for the expected shared queue publication or observes cancellation.
 *
 * @param control - Atomic header containing publication and abort state.
 * @param epoch - Expected publication version.
 * @returns True when the publication is ready, or false when it was aborted.
 */
const waitForEpoch = async (control: Int32Array, epoch: number): Promise<boolean> => {
	if (Atomics.load(control, JobQueueControlIndex.Epoch) === epoch) {
		return true;
	}

	while (true) {
		if ((Atomics.load(control, JobQueueControlIndex.StateFlags) & JobQueueStateFlags.Abort) !== 0) {
			return false;
		}

		const current = Atomics.load(control, JobQueueControlIndex.Epoch);
		if (current === epoch) {
			return true;
		}

		if (typeof Atomics.waitAsync === 'function') {
			const result = Atomics.waitAsync(control, JobQueueControlIndex.Epoch, current);
			const status = result.async ? await result.value : result.value;
			if (status === 'not-equal') {
				continue;
			}
		} else {
			Atomics.wait(control, JobQueueControlIndex.Epoch, current);
		}
	}
};
