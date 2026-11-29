/**
 * @internal
 *
 * Columnar page references and row bounds used by shard runners.
 */
export type ShardSource = {
	/**
	 * IDs of the tables represented by the current match set or ranges.
	 */
	tableIds: Int32Array;
	/**
	 * Page index of each shard within its owning table.
	 */
	pageIds: Int32Array;
	/**
	 * Inclusive first row of each shard.
	 */
	rowStarts: Int32Array;
	/**
	 * Exclusive last row bound of each shard.
	 */
	rowEnds: Int32Array;
};

/**
 * @internal
 *
 * Contiguous span of shard entries and its total row count.
 */
export type ShardBatch = {
	/**
	 * First entry of the batch in the shard buffer.
	 */
	start: number;
	/**
	 * Number of shard entries included in the batch.
	 */
	count: number;
	/**
	 * Total entity rows covered by all entries in the batch.
	 */
	rows: number;
};

/**
 * @internal
 *
 * Initial number of shard descriptions reserved in the backing columns.
 */
const DEFAULT_CAPACITY: number = 64;

/**
 * @internal
 *
 * Allocates a typed column for the requested buffer placement.
 *
 * @param length - Number of integer entries.
 * @param useShared - Whether workers will share the column.
 * @returns An integer column with the requested backing buffer.
 */
const allocateInt32 = (length: number, useShared: boolean): Int32Array => {
	if (useShared) {
		return new Int32Array(new SharedArrayBuffer(length * Int32Array.BYTES_PER_ELEMENT));
	}

	return new Int32Array(length);
};

/**
 * @internal
 *
 * Stores reusable table IDs, page IDs, and row ranges for a query's shards.
 */
export class ShardBuffer implements ShardSource {
	/**
	 * IDs of the tables represented by the current match set or ranges.
	 */
	public tableIds: Int32Array;
	/**
	 * Typed column of page indices aligned with the table IDs.
	 */
	public pageIds: Int32Array;
	/**
	 * Typed column of inclusive row starts.
	 */
	public rowStarts: Int32Array;
	/**
	 * Typed column of exclusive row ends.
	 */
	public rowEnds: Int32Array;
	/**
	 * Number of active entries.
	 */
	public length: number = 0;
	/**
	 * Number of rows or entries the storage can hold.
	 */
	public capacity: number;
	/**
	 * @private
	 *
	 * Whether replacement backing arrays must use shared memory.
	 */
	#useShared: boolean;

	/**
	 * Creates the shard columns with the requested initial capacity.
	 *
	 * @param initialCapacity - Number of shard entries initially reserved.
	 * @param useShared - Whether the backing columns can be shared with workers.
	 */
	constructor(initialCapacity: number = 0, useShared: boolean = false) {
		const capacity = Math.max(0, Math.floor(initialCapacity));
		this.#useShared = useShared;
		const resolved = capacity > 0 ? capacity : DEFAULT_CAPACITY;
		this.capacity = resolved;
		this.tableIds = allocateInt32(resolved, useShared);
		this.pageIds = allocateInt32(resolved, useShared);
		this.rowStarts = allocateInt32(resolved, useShared);
		this.rowEnds = allocateInt32(resolved, useShared);
	}

	/**
	 * Reports whether the shard columns can be shared with workers.
	 *
	 * @returns True for shared backing storage.
	 */
	public get usesSharedBuffer(): boolean {
		return this.#useShared;
	}

	/**
	 * Resets the active shard count while retaining allocated columns.
	 */
	public clear(): void {
		this.length = 0;
	}

	/**
	 * Grows the backing columns and copies the active shard entries.
	 *
	 * @param minCapacity - Minimum number of entries the buffer must hold.
	 */
	public ensureCapacity(minCapacity: number): void {
		if (minCapacity <= this.capacity) {
			return;
		}

		const next = Math.max(DEFAULT_CAPACITY, this.capacity * 2, minCapacity);
		const nextTableIds = allocateInt32(next, this.#useShared);
		const nextPageIds = allocateInt32(next, this.#useShared);
		const nextRowStarts = allocateInt32(next, this.#useShared);
		const nextRowEnds = allocateInt32(next, this.#useShared);

		nextTableIds.set(this.tableIds.subarray(0, this.length));
		nextPageIds.set(this.pageIds.subarray(0, this.length));
		nextRowStarts.set(this.rowStarts.subarray(0, this.length));
		nextRowEnds.set(this.rowEnds.subarray(0, this.length));

		this.tableIds = nextTableIds;
		this.pageIds = nextPageIds;
		this.rowStarts = nextRowStarts;
		this.rowEnds = nextRowEnds;
		this.capacity = next;
	}

	/**
	 * Appends one shard description, growing the buffer when needed.
	 *
	 * @param tableId - ID of the table in the current registry.
	 * @param pageId - Page index within the owning table or stream.
	 * @param rowStart - First row of the range, inclusive.
	 * @param rowEnd - End of the row range, exclusive.
	 */
	public push(tableId: number, pageId: number, rowStart: number, rowEnd: number): void {
		const nextIndex = this.length;
		this.ensureCapacity(nextIndex + 1);
		this.tableIds[nextIndex] = tableId;
		this.pageIds[nextIndex] = pageId;
		this.rowStarts[nextIndex] = rowStart;
		this.rowEnds[nextIndex] = rowEnd;
		this.length = nextIndex + 1;
	}
}

/**
 * @internal
 *
 * Gets or initializes a reusable batch record at the requested index.
 *
 * @param batches - Reusable list of row batches.
 * @param index - Zero-based index of the item to access.
 * @returns The record owned by the batch list.
 */
const getBatch = (batches: ShardBatch[], index: number): ShardBatch => {
	let batch = batches[index];
	if (!batch) {
		batch = { start: 0, count: 0, rows: 0 };
		batches[index] = batch;
	}

	return batch;
};

/**
 * @internal
 *
 * Groups adjacent shard entries into batches near a target row count.
 *
 * @param shards - Page and row ranges assigned to the parallel work.
 * @param targetRows - Preferred number of entity rows per batch.
 * @param batches - Reusable list of row batches.
 * @param maxBatches - Maximum batch count when positive.
 * @returns Number of active batch records at the end of planning.
 */
export const buildShardBatches = (
	shards: ShardBuffer,
	targetRows: number,
	batches: ShardBatch[],
	maxBatches: number
): number => {
	const length = shards.length;
	if (length === 0) {
		batches.length = 0;
		return 0;
	}

	const resolvedTarget = Math.max(1, Math.floor(targetRows));
	let batchIndex = 0;
	let currentRows = 0;

	let batch = getBatch(batches, batchIndex);
	batch.start = 0;
	batch.count = 0;
	batch.rows = 0;

	for (let i = 0; i < length; i++) {
		const shardRows = shards.rowEnds[i] - shards.rowStarts[i];

		if (shardRows > 0 && currentRows > 0 && currentRows + shardRows > resolvedTarget) {
			batchIndex++;
			batch = getBatch(batches, batchIndex);
			batch.start = i;
			batch.count = 0;
			batch.rows = 0;
			currentRows = 0;
		}

		batch.count++;
		batch.rows += shardRows;
		currentRows += shardRows;
	}

	let batchCount = batchIndex + 1;

	if (batchCount > maxBatches && maxBatches > 0) {
		const perBatch = Math.ceil(length / maxBatches);
		batchCount = 0;

		for (let i = 0; i < maxBatches; i++) {
			const start = i * perBatch;
			if (start >= length) {
				break;
			}

			const end = Math.min(length, start + perBatch);
			const count = end - start;
			const merged = getBatch(batches, batchCount);
			merged.start = start;
			merged.count = count;
			merged.rows = 0;

			for (let shardIndex = start; shardIndex < end; shardIndex++) {
				merged.rows += shards.rowEnds[shardIndex] - shards.rowStarts[shardIndex];
			}

			if (merged.rows > 0) {
				batchCount++;
			}
		}
	}

	batches.length = batchCount;
	return batchCount;
};
