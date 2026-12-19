import { assert } from '@dark-star/ecs';

import { SpatialResults } from './spatial-results';

/**
 * Reusable, compressed results of a batch of spatial queries.
 *
 * @remarks Matches for query `i` occupy `handles[offsets[i]..offsets[i + 1])`.
 * Each query may return zero or many handles, and empty queries have equal
 * adjacent offsets. The final offset equals the total match count. A backend
 * resets the buffer once per batch, writes all active offsets, and appends the
 * handles contiguously. Reserve space before issuing queries to avoid growth
 * during a tick.
 */
export class SpatialBatchResults extends SpatialResults {
	/** Number of queries in the active batch. */
	public queryCount = 0;
	/** One starting offset per query and a trailing offset for the total count. */
	public offsets: Uint32Array;

	constructor(queryCapacity = 0, resultCapacity = 0) {
		super(resultCapacity);
		assert(Number.isSafeInteger(queryCapacity) && queryCapacity >= 0, 'Invalid spatial query capacity');
		this.offsets = new Uint32Array(queryCapacity + 1);
	}

	/** Reserves room for the active queries and resets the match count. */
	public override reset(revision: number, queryCount = 0): void {
		this.reserveQueries(queryCount);
		super.reset(revision);
		this.queryCount = queryCount;
		this.offsets[0] = 0;
	}

	/** Ensures capacity for the query offsets, preserving their active prefix. */
	public reserveQueries(capacity: number): void {
		assert(Number.isSafeInteger(capacity) && capacity >= 0, 'Invalid spatial query capacity');
		if (capacity + 1 <= this.offsets.length) {
			return;
		}
		const offsets = new Uint32Array(Math.max(capacity + 1, this.offsets.length * 2));
		offsets.set(this.offsets.subarray(0, this.queryCount + 1));
		this.offsets = offsets;
	}
}
