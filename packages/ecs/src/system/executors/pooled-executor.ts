import { assert, isPromiseLike } from '@dark-star/misc';
import type { Query, ReadonlyTable } from '@dark-star/entities';
import type { ThreadPool } from '@dark-star/threads';

import type { JobQueuePayload, ShardBatchPayload, WorkerOutput } from '../../worker/protocol/payloads';
import type { EcsWorkerApi } from '../../threads/ecs-thread';
import { QueryResult, isShardableQuery } from '../../query/query-result';
import type { ShardableQuery } from '../../query/query-result';
import type { PagePredicate } from '../../query/page-changes';
import type { World } from '../../world/world';
import { PooledWorldSync } from '../../world/world-sync';

import type { Phase } from '../phase';
import type { System } from '../system';
import { createStageBuilder } from '../system-schedule';
import { Executor } from './executor';
import { JobQueue, JobQueueControlIndex, JobQueueStateFlags, RESOURCE_PARTITION_JOB, WHOLE_SYSTEM_JOB } from './parallel/job-queue';
import type { ShardBatch } from './parallel/shard-buffer';
import { ShardBuffer, buildShardBatches } from './parallel/shard-buffer';
import type { GetShardTable, ShardTableCache } from './parallel/shard-tables';
import { ShardRunner } from './parallel/shard-tables';

/**
 * @internal
 *
 * Reusable query shard plan, occupancy snapshot, and cursor state for one system.
 */
type QueryShardCache = ShardTableCache & {
	/**
	 * Table-topology version captured when the shard pages were built.
	 */
	queryEpoch: number;
	/**
	 * Cumulative shard count after each matching table.
	 */
	pageEnds: number[];
	/**
	 * Page occupancy versions used to refresh row counts selectively.
	 */
	tableVersions: number[];
	/**
	 * Backing memory for the data being read or written.
	 */
	buffer: ShardBuffer;
	/**
	 * Reusable list of row batches.
	 */
	batches: ShardBatch[];
	/**
	 * Number of active RPC batches planned for the current shard buffer.
	 */
	batchCount: number;
	/**
	 * Reusable RPC batch descriptions for the current shard columns.
	 */
	batchPayloads: ShardBatchPayload[];
	/**
	 * Total populated entity rows across this query's shard pages.
	 */
	totalRows: number;
	/**
	 * Number of shard pages containing at least one row.
	 */
	livePages: number;
	/**
	 * Minimum populated rows used to decide whether a query should dispatch.
	 */
	minParallelRows: number;
	/**
	 * Batch limit used when the current RPC plan was built.
	 */
	batchCap: number;
	/**
	 * Number of systems sharing parallel capacity when the cached plan was built.
	 */
	parallelCount: number;
	/**
	 * Runner invoking the system on calling-thread shard work.
	 */
	runner: ShardRunner;
	/**
	 * Reusable temporary tables supplied to the local shard runner.
	 */
	localTables: ReadonlyTable[];
};

/**
 * @internal
 *
 * Multiplier used to budget RPC batches relative to available worker threads.
 */
const BATCH_SCALE: number = 2;
/**
 * @internal
 *
 * Lower bound on the size of a query batch, in entity rows.
 */
const MIN_BATCH_ROWS: number = 256;

/**
 * @internal
 *
 * Maximum number of live query pages claimed by one shared queue job.
 */
const QUERY_PAGES_PER_JOB = 8;

/**
 * @internal
 *
 * Executes dependency stages across the main thread and the ECS worker pool.
 */
export class PooledExecutor extends Executor {
	/**
	 * @private
	 *
	 * Reuses the compiled phase dependencies when matching query tables change.
	 */
	readonly #buildStages: ReturnType<typeof createStageBuilder>;

	/**
	 * @private
	 *
	 * Ordered groups of systems eligible to execute together.
	 */
	#stages: number[][];
	/**
	 * @private
	 *
	 * Reusable storage for outstanding invocations in a stage.
	 */
	#promiseBuffer: PromiseLike<void>[] = [];
	/**
	 * @private
	 *
	 * Eligible systems that can share the stage's worker queue.
	 */
	readonly #workerSystems: number[] = [];
	/**
	 * @private
	 *
	 * Systems executed on the calling thread after dispatching shared work.
	 */
	readonly #localSystems: number[] = [];
	/**
	 * @private
	 *
	 * Synchronizer applying local commands and publishing worker-visible changes.
	 */
	#sync: PooledWorldSync;
	/**
	 * @private
	 *
	 * The world's ECS workers used for system and queue dispatch.
	 */
	#pool: ThreadPool<EcsWorkerApi>;
	/**
	 * @private
	 *
	 * Reusable query plans and runners keyed by system index.
	 */
	#shardCaches: Map<number, QueryShardCache> = new Map();
	/**
	 * @private
	 *
	 * Function resolving a table ID in this world.
	 */
	readonly #getTable: GetShardTable;
	/**
	 * @private
	 *
	 * Queries whose matching tables affect disjointness in the current schedule.
	 */
	readonly #scheduleQueries: readonly Readonly<Query>[];
	/**
	 * @private
	 *
	 * Topology versions captured when the execution stages were built.
	 */
	readonly #scheduleVersions: Float64Array;
	/**
	 * @private
	 *
	 * Whether shared memory and atomic operations are available for queue dispatch.
	 */
	readonly #jobQueueEnabled: boolean;
	/**
	 * @private
	 *
	 * Reusable shared queue allocated on the first stage needing one.
	 */
	#jobQueue: JobQueue | null = null;

	/**
	 * @private
	 *
	 * Forwards worker-produced changes to the synchronizer.
	 *
	 * @param result - Output returned by a worker invocation.
	 */
	readonly #receiveOutput = (result: unknown): void => {
		this.#sync.queueWorkerOutput(result as WorkerOutput | undefined);
	};

	/**
	 * Binds the world and builds its initial execution stages.
	 *
	 * @param world - World whose registry and services resolve this operation.
	 * @param systems - Systems in their world registration order.
	 * @param phases - Assignments used to compile the tick's dependency graph.
	 */
	constructor(world: World, systems: Iterable<System>, phases?: ReadonlyMap<System, Phase>) {
		assert(world.threads.ecs, 'PooledExecutor requires ecs thread pool');
		assert(world.sync instanceof PooledWorldSync, 'PooledExecutor requires pooled world synchronization');
		super(world, systems);
		this.#buildStages = createStageBuilder(this.systemList, phases);
		this.#stages = [];
		this.#sync = world.sync;
		this.#pool = world.threads.ecs;
		this.#getTable = world.registry.getTable.bind(world.registry);
		this.#jobQueueEnabled = typeof SharedArrayBuffer === 'function' && typeof Atomics !== 'undefined';
		const scheduleQueries = new Set<Readonly<Query>>();
		for (let i = 0; i < this.systemList.length; i++) {
			const params = this.getParams(i);
			for (const param of params) {
				if (param instanceof QueryResult) {
					scheduleQueries.add(param.query);
				}
			}
		}

		this.#scheduleQueries = Array.from(scheduleQueries);
		this.#scheduleVersions = new Float64Array(this.#scheduleQueries.length);
		this.#rebuildStages();
	}

	/** Releases cached query shard arguments and system parameter bindings. */
	public override dispose(): void {
		this.#shardCaches.clear();
		this.#jobQueue = null;
		super.dispose();
	}

	/**
	 * Runs eligible stages, publishes worker-visible changes, and commits deferred commands at tick
	 * boundaries.
	 *
	 * @param deltaTime - Elapsed simulation time in seconds.
	 * @returns A promise for completion of the tick.
	 */
	public async run(deltaTime: number = 0): Promise<void> {
		if (this.#sync.hasPendingChanges()) {
			await this.#sync.commit(false);
		}

		if (this.#scheduleChanged()) {
			this.#rebuildStages();
		}

		let stages = this.#stages;
		let completed: Set<number> | undefined;
		for (let i = 0; i < stages.length; i++) {
			const observed = this.beginStage();
			try {
				await this.#executeStage(stages[i], deltaTime);
			} catch (error) {
				this.endStage();
				throw error;
			}

			this.endStage(observed);

			if (i + 1 === stages.length) {
				break;
			}

			const publication = this.#sync.publish();
			if (publication) {
				await publication;
			}

			if (this.#scheduleChanged()) {
				// New matching tables can invalidate the disjointness of a later stage.
				const handled = completed ??= new Set<number>();
				for (let j = 0; j <= i; j++) {
					for (const index of stages[j]) {
						handled.add(index);
					}
				}

				this.#rebuildStages();
				stages = this.#stages
					.map((stage) => stage.filter((index) => !handled.has(index)))
					.filter((stage) => stage.length > 0);
				i = -1;
			}
		}

		if (this.#sync.hasPendingChanges()) {
			await this.#sync.commit(this.#sync.hasPendingWorkerCommands);
		}
	}

	/**
	 * @private
	 *
	 * Dispatches eligible systems within a stage and collects their reported output.
	 *
	 * @param stage - System indices allowed to run together.
	 * @param deltaTime - Elapsed simulation time in seconds.
	 * @returns A promise for completion of the stage.
	 */
	async #executeStage(stage: number[], deltaTime: number): Promise<void> {
		if (stage.length === 1 && !this.systemList[stage[0]].isParallel) {
			const index = stage[0];
			if (this.shouldRun(index, deltaTime)) {
				this.observeChanges(index);
				const result = this.execute(index);
				if (isPromiseLike(result)) {
					await result;
				}
			}
			return;
		}

		const promises = this.#promiseBuffer;
		const workerSystems = this.#workerSystems;
		const localSystems = this.#localSystems;
		promises.length = 0;
		workerSystems.length = 0;
		localSystems.length = 0;
		try {
			for (const index of stage) {
				if (!this.shouldRun(index, deltaTime)) {
					continue;
				}

				this.observeChanges(index);
				const system = this.systemList[index];
				if (!system.canRunInWorker) {
					localSystems.push(index);
				} else if (this.#jobQueueEnabled || system.isParallel) {
					workerSystems.push(index);
				} else {
					promises.push(this.#pool.call('runSystem', [index]).then(this.#receiveOutput));
				}
			}

			const jobCount = this.#jobQueueEnabled ? this.#prepareJobQueue(workerSystems) : 0;
			const queue = jobCount > 0 ? this.#jobQueue! : undefined;
			const inline = jobCount === 1 && localSystems.length === 0;
			// Give workers access to the queue before starting callbacks that require main.
			if (queue && !inline) {
				const args = [queue.view, queue.publish(jobCount)];
				const workerCount = Math.min(jobCount, this.#pool.threads);
				for (let i = 0; i < workerCount; i++) {
					promises.push(this.#pool.call('runJobQueue', args).then(this.#receiveOutput));
				}
			}

			for (const index of localSystems) {
				const result = this.execute(index);
				if (isPromiseLike(result)) {
					promises.push(result);
				}
			}

			if (queue) {
				const result = inline ? this.#runQueueJob(queue.view, 0) : this.#drainJobQueue(queue, jobCount);
				if (isPromiseLike(result)) {
					promises.push(result);
				}
			} else if (!this.#jobQueueEnabled) {
				for (const index of workerSystems) {
					promises.push(this.#runParallelSystem(index, workerSystems.length));
				}
			}

			if (promises.length > 0) {
				await Promise.all(promises);
			}
		} catch (error) {
			this.#jobQueue?.abort();
			await Promise.allSettled(promises);
			throw error;
		}
	}

	/**
	 * @private
	 *
	 * Executes a parallel request when the shared queue is unavailable. Query shards
	 * can use worker RPC batches. Resource regions run locally in collection order.
	 *
	 * @param index - System to execute.
	 * @param parallelCount - Number of parallel systems in the stage.
	 * @returns A promise that settles when local and worker shard batches complete.
	 */
	async #runParallelSystem(index: number, parallelCount: number): Promise<void> {
		if (this.getPartitions(index)) {
			return this.execute(index);
		}

		const cache = this.#prepareShards(index, parallelCount);

		if (cache.buffer.length === 0 || cache.totalRows === 0) {
			return;
		}

		const batches = cache.batches;
		const batchCount = cache.batchCount;
		if (cache.totalRows <= cache.minParallelRows || batchCount <= 1) {
			const batch = batches[0];
			const localResult = this.#runLocalBatch(cache, batch.start, batch.count);
			if (isPromiseLike(localResult)) {
				await localResult;
			}
			return;
		}

		const promises: PromiseLike<unknown>[] = [];
		const localBatchIndex = batchCount - 1;
		try {
			for (let i = 0; i < localBatchIndex; i++) {
				const payload = this.#getBatchPayload(cache, batches[i], i);
				promises.push(this.#pool.call('runSystemBatch', [index, payload]).then(this.#receiveOutput));
			}

			const batch = batches[localBatchIndex];
			const localResult = this.#runLocalBatch(cache, batch.start, batch.count);
			if (isPromiseLike(localResult)) {
				promises.push(localResult);
			}

			await Promise.all(promises);
		} catch (error) {
			await Promise.allSettled(promises);
			throw error;
		}
	}

	/**
	 * @private
	 *
	 * Packs whole systems and page or region jobs into one stage queue.
	 *
	 * @remarks
	 * Small queries contribute a single whole-system job. The first pass sizes
	 * the queue, then the second pass packs the jobs before threads can claim them.
	 *
	 * @param indices - Systems selected for this submission, in stage order.
	 * @returns Number of jobs available to publish.
	 */
	#prepareJobQueue(indices: readonly number[]): number {
		let entryCount = 0;

		for (let i = 0; i < indices.length; i++) {
			const index = indices[i];
			if (!this.systemList[index].isParallel) {
				entryCount++;
				continue;
			}

			const partitions = this.getPartitions(index);
			if (partitions) {
				entryCount += partitions.prepare();
				continue;
			}

			const cache = this.#prepareShards(index);
			if (cache.totalRows > 0) {
				entryCount += cache.totalRows <= cache.minParallelRows ? 1 : cache.livePages;
			}
		}

		if (entryCount === 0) {
			return 0;
		}

		let queue = this.#jobQueue;
		if (!queue) {
			queue = new JobQueue(entryCount);
			this.#jobQueue = queue;
		}

		queue.ensureCapacity(entryCount);

		let jobCount = 0;
		let cursor = 0;
		const payload = queue.view;
		for (let i = 0; i < indices.length; i++) {
			const index = indices[i];
			const parallel = this.systemList[index].isParallel;
			const partitions = parallel ? this.getPartitions(index) : undefined;
			if (partitions) {
				const count = partitions.count;
				for (let region = 0; region < count; region++) {
					payload.systemIds[jobCount] = index;
					payload.tableIds[cursor] = RESOURCE_PARTITION_JOB;
					payload.pageIds[cursor++] = region;
					payload.jobEnds[jobCount++] = cursor;
				}
				continue;
			}

			const cache = parallel ? this.#getShardCache(index) : undefined;
			if (cache?.totalRows === 0) {
				continue;
			}

			if (!cache || cache.totalRows <= cache.minParallelRows) {
				payload.systemIds[jobCount] = index;
				payload.tableIds[cursor++] = WHOLE_SYSTEM_JOB;
				payload.jobEnds[jobCount++] = cursor;
				continue;
			}

			const buffer = cache.buffer;
			let start = cursor;
			for (let shardIndex = 0; shardIndex < buffer.length; shardIndex++) {
				if (buffer.rowEnds[shardIndex] === 0) {
					continue;
				}

				payload.tableIds[cursor] = buffer.tableIds[shardIndex];
				payload.pageIds[cursor++] = buffer.pageIds[shardIndex];
				if (cursor - start === QUERY_PAGES_PER_JOB) {
					payload.systemIds[jobCount] = index;
					payload.jobEnds[jobCount++] = cursor;
					start = cursor;
				}
			}

			if (cursor > start) {
				payload.systemIds[jobCount] = index;
				payload.jobEnds[jobCount++] = cursor;
			}
		}

		assert(cursor === entryCount, 'Job queue length mismatch');

		return jobCount;
	}

	/**
	 * @private
	 *
	 * Claims available shared jobs on the calling thread until the publication is drained or
	 * aborted.
	 *
	 * @param queue - Current stage work queue.
	 * @param jobCount - Number of jobs available to claim.
	 * @returns A promise for completion of local claims and their callbacks.
	 */
	async #drainJobQueue(queue: JobQueue, jobCount: number): Promise<void> {
		if (jobCount <= 0) {
			return;
		}

		const payload = queue.view;
		const control = payload.control;

		try {
			while (true) {
				if ((Atomics.load(control, JobQueueControlIndex.StateFlags) & JobQueueStateFlags.Abort) !== 0) {
					break;
				}

				const jobIndex = Atomics.add(control, JobQueueControlIndex.JobHead, 1);
				if (jobIndex >= jobCount) {
					break;
				}

				const result = this.#runQueueJob(payload, jobIndex);
				if (isPromiseLike(result)) {
					await result;
				}
			}
		} catch (error) {
			queue.abort();
			throw error;
		}
	}

	/**
	 * @private
	 *
	 * Dispatches a claimed job and its packed entries to the matching local runner.
	 *
	 * @param queue - Shared columns for the current publication.
	 * @param jobIndex - Job already claimed by the calling thread.
	 * @returns The result of the whole-system, query batch, or resource-region callback.
	 */
	#runQueueJob(queue: JobQueuePayload, jobIndex: number): void | Promise<void> {
		const systemId = queue.systemIds[jobIndex];
		const start = jobIndex > 0 ? queue.jobEnds[jobIndex - 1] : 0;
		const tableId = queue.tableIds[start];
		if (tableId === WHOLE_SYSTEM_JOB) {
			return this.execute(systemId);
		}

		if (tableId === RESOURCE_PARTITION_JOB) {
			return this.getPartitions(systemId)!.run(queue.pageIds[start]);
		}

		const cache = this.#shardCaches.get(systemId);
		return cache?.runner.run(cache, queue, start, queue.jobEnds[jobIndex] - start, this.#getTable, cache.localTables);
	}

	/**
	 * @private
	 *
	 * Populates the reusable RPC payload describing a query batch.
	 *
	 * @param cache - Cached layouts and reusable state for this operation.
	 * @param batch - The batch describing the rows to process.
	 * @param batchIndex - Slot used to cache this payload.
	 * @returns Worker request describing the assigned shard entries.
	 */
	#getBatchPayload(cache: QueryShardCache, batch: ShardBatch, batchIndex: number): ShardBatchPayload {
		let payload = cache.batchPayloads[batchIndex];
		if (!payload) {
			payload = {
				tableIds: cache.buffer.tableIds,
				pageIds: cache.buffer.pageIds,
				rowStarts: cache.buffer.rowStarts,
				rowEnds: cache.buffer.rowEnds,
				start: batch.start,
				count: batch.count
			};
			cache.batchPayloads[batchIndex] = payload;
			return payload;
		}

		payload.tableIds = cache.buffer.tableIds;
		payload.pageIds = cache.buffer.pageIds;
		payload.rowStarts = cache.buffer.rowStarts;
		payload.rowEnds = cache.buffer.rowEnds;
		payload.start = batch.start;
		payload.count = batch.count;
		return payload;
	}

	/**
	 * @private
	 *
	 * Computes the batch limit available to one system in a parallel stage.
	 *
	 * @param parallelCount - Number of parallel systems sharing the stage.
	 * @returns The positive batch limit per system.
	 */
	#getMaxBatches(parallelCount: number): number {
		const perStage = Math.floor((this.#pool.threads * BATCH_SCALE) / Math.max(1, parallelCount));
		return Math.max(1, perStage);
	}

	/**
	 * @private
	 *
	 * Executes a span of the cached shard entries on the calling thread.
	 *
	 * @param cache - Cached layouts and reusable state for this operation.
	 * @param start - First shard entry in the span.
	 * @param count - Number of entries to run.
	 * @returns Completion of the calling-thread invocation.
	 */
	#runLocalBatch(cache: QueryShardCache, start: number, count: number): void | Promise<void> {
		return cache.runner.run(cache, cache.buffer, start, count, this.#getTable, cache.localTables);
	}

	/**
	 * @private
	 *
	 * Refreshes page topology and occupancy before planning dispatched work.
	 *
	 * @param index - System registration index.
	 * @param parallelCount - Number of parallel systems sharing capacity when using RPC batches.
	 * @returns The updated shard cache.
	 */
	#prepareShards(index: number, parallelCount = 1): QueryShardCache {
		const cache = this.#getShardCache(index);
		const query = this.getParams(index)[0] as ShardableQuery;
		const { tables, tableEpoch } = query.query;
		const matches = query.pageChanges?.predicate();
		let rebuild = matches !== undefined || cache.queryEpoch !== tableEpoch;
		let pageEnd = 0;
		// Storage retains allocated pages. Appending a page changes its table's range in the plan.
		for (let i = 0; !rebuild && i < tables.length; i++) {
			pageEnd += tables[i].pages.length;
			rebuild = cache.pageEnds[i] !== pageEnd;
		}

		let reweight = rebuild;
		if (rebuild) {
			this.#buildShardPages(cache, tables, matches);
			cache.queryEpoch = tableEpoch;
		} else {
			for (let i = 0; i < tables.length; i++) {
				const table = tables[i];
				if (cache.tableVersions[i] === table.occupancyVersion) {
					continue;
				}

				this.#refreshShardCounts(cache, table, i);
				reweight = true;
			}
		}

		// The shared queue groups live whole pages at publication. The RPC fallback uses weighted batches.
		const maxBatches = this.#jobQueueEnabled ? 0 : this.#getMaxBatches(parallelCount);
		if (maxBatches > 0 && (reweight || cache.batchCap !== maxBatches || cache.parallelCount !== parallelCount)) {
			const { minParallelRows, totalRows } = cache;
			const workerScale = this.#pool.threads / Math.max(1, parallelCount);
			const targetRows = totalRows <= minParallelRows
				? totalRows
				: Math.max(minParallelRows, Math.ceil(totalRows / Math.max(1, workerScale * BATCH_SCALE)));
			cache.batchCount = buildShardBatches(cache.buffer, targetRows, cache.batches, maxBatches);
			cache.batchCap = maxBatches;
			cache.parallelCount = parallelCount;
		}

		return cache;
	}

	/**
	 * @private
	 *
	 * Rebuilds the page entries and table occupancy snapshots in a shard cache.
	 *
	 * @param cache - Cached layouts and reusable state for this operation.
	 * @param tables - Tables included in the current match set or operation.
	 * @param matches - Optional page revision predicate evaluated before enqueuing work.
	 */
	#buildShardPages(cache: QueryShardCache, tables: readonly ReadonlyTable[], matches?: PagePredicate): void {
		const { buffer, pageEnds, tableVersions } = cache;
		buffer.clear();
		pageEnds.length = tables.length;
		tableVersions.length = tables.length;

		cache.totalRows = 0;
		cache.livePages = 0;
		let maxPageCapacity = 0;

		for (let tableIndex = 0; tableIndex < tables.length; tableIndex++) {
			const table = tables[tableIndex];
			tableVersions[tableIndex] = table.occupancyVersion;
			const pages = table.pages;
			maxPageCapacity = Math.max(maxPageCapacity, table.pageCapacity);

			for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
				const page = pages[pageIndex];
				const count = page.count;
				if (matches && (count === 0 || !matches(table, page))) {
					continue;
				}

				buffer.push(table.id, page.id, 0, count);
				cache.totalRows += count;
				cache.livePages += Number(count > 0);
			}
			pageEnds[tableIndex] = buffer.length;
		}

		cache.minParallelRows = Math.max(MIN_BATCH_ROWS, Math.floor(maxPageCapacity / 2));
	}

	/**
	 * @private
	 *
	 * Updates row counts for a table whose occupancy version changed.
	 *
	 * @param cache - Cached layouts and reusable state for this operation.
	 * @param table - Table whose type, layout, or pages are used.
	 * @param tableIndex - Index of the table in this query's match list.
	 */
	#refreshShardCounts(cache: QueryShardCache, table: ReadonlyTable, tableIndex: number): void {
		const counts = cache.buffer.rowEnds;
		const pages = table.pages;
		const start = tableIndex > 0 ? cache.pageEnds[tableIndex - 1] : 0;
		for (let i = 0; i < pages.length; i++) {
			const count = pages[i].count;
			const previous = counts[start + i];
			counts[start + i] = count;
			cache.totalRows += count - previous;
			cache.livePages += Number(count > 0) - Number(previous > 0);
		}
		cache.tableVersions[tableIndex] = table.occupancyVersion;
	}

	/**
	 * @private
	 *
	 * Returns or creates the cache and reusable runner for a query system.
	 *
	 * @param systemIndex - System registration index.
	 * @returns The system's shard cache.
	 */
	#getShardCache(systemIndex: number): QueryShardCache {
		let cache = this.#shardCaches.get(systemIndex);
		if (!cache) {
			const params = this.getParams(systemIndex);
			const query = params[0];
			assert(isShardableQuery(query), 'Parallel systems require a page-shardable query');

			cache = {
				queryEpoch: -1,
				pageEnds: [],
				tableVersions: [],
				buffer: new ShardBuffer(0, this.#jobQueueEnabled),
				batches: [],
				batchCount: 0,
				batchPayloads: [],
				runner: new ShardRunner(this.systemList[systemIndex].fn, params, query),
				shardTables: new Map(),
				shardEpoch: 0,
				totalRows: 0,
				livePages: 0,
				minParallelRows: 0,
				batchCap: 0,
				parallelCount: 0,
				localTables: []
			};
			this.#shardCaches.set(systemIndex, cache);
		}

		return cache;
	}

	/**
	 * @private
	 *
	 * Recomputes dependency and access stages from current matching table sets.
	 */
	#rebuildStages(): void {
		const tableSets = this.#collectTableSets();
		this.#stages = this.#buildStages(tableSets);
		for (let i = 0; i < this.#scheduleQueries.length; i++) {
			this.#scheduleVersions[i] = this.#scheduleQueries[i].tableEpoch;
		}
	}

	/**
	 * @private
	 *
	 * Tests whether a tracked query gained a table since stage construction.
	 *
	 * @returns True when the execution stages need to be refreshed.
	 */
	#scheduleChanged(): boolean {
		for (let i = 0; i < this.#scheduleQueries.length; i++) {
			if (this.#scheduleQueries[i].tableEpoch !== this.#scheduleVersions[i]) {
				return true;
			}
		}

		return false;
	}

	/**
	 * @private
	 *
	 * Collects the known matching table IDs for each scheduled system.
	 *
	 * @returns A table ID set per system, with null where the scope is unavailable.
	 */
	#collectTableSets(): Array<ReadonlySet<number> | null> {
		const sets: Array<ReadonlySet<number> | null> = new Array(this.systemList.length);

		for (let i = 0; i < this.systemList.length; i++) {
			let tableIds: Set<number> | null = null;
			for (const param of this.getParams(i)) {
				if (param instanceof QueryResult) {
					tableIds ??= new Set();
					for (const id of param.query.tableIds) {
						tableIds.add(id);
					}
				}
			}

			sets[i] = tableIds;
		}

		return sets;
	}
}
