import { assert } from '@dark-star/ecs';

/**
 * Reusable structure-of-arrays storage for overlapping spatial handle pairs.
 *
 * @remarks Each pair uses the smaller handle in `first` and the larger in
 * `second`. All active pairs belong to the same published index revision.
 * Structures reuse their own buffer by default. Callers may provide a separate
 * buffer when they need independent results or want to reserve capacity.
 */
export class SpatialPairResultBuffer implements Disposable {
	/** Number of valid pairs in the active prefix of both columns. */
	public count = 0;
	/** Revision of the index against which these pairs were generated. */
	public revision = 0;
	/** Smaller handle of each pair. */
	public first: Uint32Array;
	/** Larger handle of each pair. */
	public second: Uint32Array;

	/**
	 * Allocates the initial pair columns.
	 *
	 * @param capacity - Expected number of overlapping pairs.
	 */
	constructor(capacity = 0) {
		assert(Number.isSafeInteger(capacity) && capacity >= 0, 'Invalid spatial pair capacity');
		this.first = new Uint32Array(capacity);
		this.second = new Uint32Array(capacity);
	}

	/**
	 * Clears the active pair count and records the queried index revision.
	 *
	 * @param revision - Current published index revision.
	 */
	public reset(revision: number): void {
		this.count = 0;
		this.revision = revision;
	}

	/**
	 * Grows both columns together while preserving active pairs.
	 *
	 * @param capacity - Minimum number of pairs to accommodate.
	 */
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

	/**
	 * Releases both pair columns and clears the active pair count and revision.
	 *
	 * @remarks Subsequent queries may reserve storage again. Previously
	 * borrowed columns become eligible for collection when their remaining
	 * references are released.
	 */
	public dispose(): void {
		this.count = 0;
		this.revision = 0;
		this.first = new Uint32Array(0);
		this.second = new Uint32Array(0);
	}

	/**
	 * Releases the pair buffer through the disposable protocol.
	 */
	public [Symbol.dispose](): void {
		this.dispose();
	}
}

/** Optional category and ownership filters for an overlapping-pair query. */
export interface SpatialPairQuery {
	/** Both entries must share a category bit with this mask. Defaults to all categories. */
	readonly mask?: number;
	/**
	 * Include overlapping pairs of two stationary entries.
	 *
	 * @remarks By default, each returned pair has at least one moving entry.
	 * Set this option to true to include stationary overlaps, for example
	 * when validating level geometry or updating static objects.
	 * @defaultValue false
	 */
	readonly includeStaticPairs?: boolean;
	/** Inclusive lower bound on the smaller handle of each pair. Defaults to zero. */
	readonly startHandle?: number;
	/** Exclusive upper bound on the smaller handle. Defaults to `2 ** 32`. */
	readonly endHandle?: number;
}
