import { ReadonlyTable } from '@dark-star/entities';

import { RelationshipQueryResult } from '../../../query/query-result';
import type { QueryCursor, ShardableQuery } from '../../../query/query-result';

import type { ShardSource } from './shard-buffer';

/**
 * @internal
 *
 * Retains temporary table views across shard invocations.
 */
export type ShardTableCache = {
	/**
	 * Reusable table views keyed by authoritative table ID and the last invocation epoch.
	 */
	shardTables: Map<number, { table: ReadonlyTable; epoch: number }>;
	/**
	 * Invocation version used to reset each reused table view once per shard.
	 */
	shardEpoch: number;
};

/**
 * @internal
 *
 * Resolves a table ID referenced by shard entries.
 *
 * @param tableId - ID of the table in the current registry.
 * @returns The backing table if available.
 */
export type GetShardTable = (tableId: number) => ReadonlyTable | undefined;

/**
 * @internal
 *
 * Collects the pages owned by a shard into reusable table views.
 *
 * @param cache - Cached layouts and reusable state for this operation.
 * @param shards - Page and row ranges assigned to the parallel work.
 * @param start - First shard entry to bind.
 * @param count - Number of shard entries to bind.
 * @param getTable - Function resolving a table ID in this world.
 * @param target - Reusable table array populated with the bound views.
 * @returns The populated destination table array.
 */
export const buildShardTables = (
	cache: ShardTableCache,
	shards: Pick<ShardSource, 'tableIds' | 'pageIds'>,
	start: number,
	count: number,
	getTable: GetShardTable,
	target: ReadonlyTable[]
): ReadonlyTable[] => {
	const shardTables = cache.shardTables;
	const shardEpoch = cache.shardEpoch + 1;
	cache.shardEpoch = shardEpoch;

	target.length = 0;

	for (let i = 0; i < count; i++) {
		const index = start + i;
		const base = getTable(shards.tableIds[index]);
		if (!base) {
			continue;
		}

		const page = base.pages[shards.pageIds[index]];
		if (!page || page.count === 0) {
			continue;
		}

		let entry = shardTables.get(base.id);
		if (!entry) {
			entry = {
				table: new ReadonlyTable(base.id, base.type, base.columnLayout, base.pageCapacity, base.pageBufferSize),
				epoch: shardEpoch
			};
			shardTables.set(base.id, entry);
			target.push(entry.table);
		} else if (entry.epoch !== shardEpoch) {
			entry.epoch = shardEpoch;
			entry.table.pages.length = 0;
			target.push(entry.table);
		}

		entry.table.pages.push(page);
	}

	return target;
};

/**
 * @internal
 *
 * System invocation with its primary query restricted to the current shard.
 *
 * @param params - Resolved arguments, including the shard's query cursor.
 * @returns Completion of the invocation.
 */
type ShardFunction = (...params: unknown[]) => void | Promise<void>;

/**
 * @internal
 *
 * Binds a reusable query cursor and parameter list to each shard batch.
 */
export class ShardRunner {
	/**
	 * @private
	 *
	 * Callback invoked with the bound system parameters.
	 */
	readonly #fn: ShardFunction;
	/**
	 * @private
	 *
	 * System parameter declarations or bound arguments in order.
	 */
	readonly #params: unknown[];
	/**
	 * @private
	 *
	 * Reusable query cursor rebound to the shard's temporary table set.
	 */
	readonly #cursor: Pick<QueryCursor, 'setTables'>;

	/**
	 * Binds a stable parameter tuple and a reusable query cursor to the callback.
	 *
	 * @param fn - System callback running on the active shard.
	 * @param params - Resolved parameters to copy into the runner.
	 * @param query - Resolved query used to create the reusable cursor.
	 */
	constructor(fn: ShardFunction, params: readonly unknown[], query: ShardableQuery) {
		this.#fn = fn;
		this.#params = params.slice();

		if (query instanceof RelationshipQueryResult) {
			const cursor = query.createShardCursor();
			this.#cursor = cursor;
			this.#params[0] = cursor.result;
		} else {
			this.#cursor = query.createCursor();
			this.#params[0] = this.#cursor;
		}
	}

	/**
	 * Binds the selected shard entries and invokes the callback if there are available tables.
	 *
	 * @param cache - Cached layouts and reusable state for this operation.
	 * @param shards - Page and row ranges assigned to the parallel work.
	 * @param start - First shard entry assigned to this invocation.
	 * @param count - Number of entries to bind.
	 * @param getTable - Function resolving a table ID in this world.
	 * @param tables - Reusable list used to build the query cursor's table set.
	 * @returns Completion of the callback when invoked.
	 */
	public run(
		cache: ShardTableCache,
		shards: Pick<ShardSource, 'tableIds' | 'pageIds'>,
		start: number,
		count: number,
		getTable: GetShardTable,
		tables: ReadonlyTable[]
	): void | Promise<void> {
		if (count === 0) {
			return;
		}

		buildShardTables(cache, shards, start, count, getTable, tables);
		if (tables.length > 0) {
			this.#cursor.setTables(tables);
			const fn = this.#fn;
			return fn(...this.#params);
		}
	}
}
