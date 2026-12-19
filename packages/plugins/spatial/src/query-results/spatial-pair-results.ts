import { assert } from '@dark-star/ecs';

/**
 * Reusable structure-of-arrays storage for overlapping spatial handle pairs.
 *
 * @remarks Each pair uses the smaller handle in `first` and the larger in
 * `second`. All active pairs belong to the same published index revision.
 * Buffers can be retained across ticks and grown when necessary.
 */
export class SpatialPairResults {
	/** Number of valid pairs in the active prefix of both columns. */
	public count = 0;
	/** Revision of the index against which these pairs were generated. */
	public revision = 0;
	/** Smaller handle of each pair. */
	public first: Uint32Array;
	/** Larger handle of each pair. */
	public second: Uint32Array;

	constructor(capacity = 0) {
		assert(Number.isSafeInteger(capacity) && capacity >= 0, 'Invalid spatial pair capacity');
		this.first = new Uint32Array(capacity);
		this.second = new Uint32Array(capacity);
	}

	/** Clears the active pair count and records the queried index revision. */
	public reset(revision: number): void {
		this.count = 0;
		this.revision = revision;
	}

	/** Grows both columns together while preserving active pairs. */
	public reserve(capacity: number): void {
		assert(Number.isSafeInteger(capacity) && capacity >= 0, 'Invalid spatial pair capacity');
		if (capacity <= this.first.length) {
			return;
		}
		const length = Math.max(capacity, this.first.length * 2);
		const first = new Uint32Array(length);
		const second = new Uint32Array(length);
		first.set(this.first.subarray(0, this.count));
		second.set(this.second.subarray(0, this.count));
		this.first = first;
		this.second = second;
	}
}

/** Optional category and ownership filters for an overlapping-pair query. */
export interface SpatialPairQuery {
	/** Both entries must share a category bit with this mask. Defaults to all categories. */
	readonly mask?: number;
	/** Include overlapping pairs of two stationary entries. Defaults to true. */
	readonly includeStaticPairs?: boolean;
	/** Inclusive lower bound on the smaller handle of each pair. Defaults to zero. */
	readonly startHandle?: number;
	/** Exclusive upper bound on the smaller handle. Defaults to `2 ** 32`. */
	readonly endHandle?: number;
}
