import { assert } from '@dark-star/ecs';

import { SpatialResultBuffer } from './spatial-result-buffer';

/**
 * Reusable, compressed results of a batch of spatial queries.
 *
 * @remarks Matches for query `i` occupy `handles[offsets[i]..offsets[i + 1])`.
 * Each query may return zero or many handles, and empty queries have equal
 * adjacent offsets. The final offset equals the total match count. A backend
 * resets the buffer once per batch, writes all active offsets, and appends the
 * handles contiguously. Structures reuse their own buffer by default and
 * grow its capacity as necessary. Explicit buffers can be reused by callers
 * that need independent results or want to reserve capacity in advance.
 */
export class SpatialBatchResultBuffer extends SpatialResultBuffer {
	/** Number of queries in the active batch. */
	public queryCount = 0;
	/** One starting offset per query and a trailing offset for the total count. */
	public offsets: Uint32Array;

	/**
	 * Allocates the initial query offsets and matching handles.
	 *
	 * @param queryCapacity - Expected number of queries per batch.
	 * @param resultCapacity - Expected total number of matching handles.
	 */
	constructor(queryCapacity = 0, resultCapacity = 0) {
		super(resultCapacity);
		assert(Number.isSafeInteger(queryCapacity) && queryCapacity >= 0, 'Invalid spatial query capacity');
		this.offsets = new Uint32Array(queryCapacity + 1);
	}

	/**
	 * Reserves room for the active queries and resets the match count.
	 *
	 * @param revision - Current published index revision.
	 * @param queryCount - Number of active queries in the batch.
	 */
	public override reset(revision: number, queryCount = 0): void {
		this.reserveQueries(queryCount);
		super.reset(revision);
		this.queryCount = queryCount;
		this.offsets[0] = 0;
	}

	/**
	 * Ensures capacity for the query offsets, preserving their active prefix.
	 *
	 * @param capacity - Minimum number of queries to accommodate.
	 */
	public reserveQueries(capacity: number): void {
		assert(Number.isSafeInteger(capacity) && capacity >= 0, 'Invalid spatial query capacity');
		if (capacity + 1 <= this.offsets.length) {
			return;
		}
		const offsets = new Uint32Array(Math.max(capacity + 1, this.offsets.length * 2));
		offsets.set(this.offsets.subarray(0, this.queryCount + 1));
		this.offsets = offsets;
	}

	/**
	 * Releases the handle storage and query offsets.
	 *
	 * @remarks The empty batch retains only its trailing zero offset.
	 */
	public override dispose(): void {
		super.dispose();
		this.queryCount = 0;
		this.offsets = new Uint32Array(1);
	}
}
