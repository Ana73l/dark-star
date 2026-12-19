import { assert } from '@dark-star/ecs';

/**
 * Reusable buffer for queries that can match multiple indexed entities.
 *
 * @remarks
 * Handles are numeric references local to a spatial index and its published
 * revision. Resolve them through that index's `getEntity()` method before a
 * subsequent rebuild changes the revision. The first `count` elements are
 * valid results. Spatial structures reuse a thread-local buffer by default.
 * Supply your own buffer to a query when its results must remain available
 * across subsequent queries. Reusing the same buffer overwrites its active
 * results, and growing it may replace its backing array. Dispose the buffer
 * when its retained capacity is no longer needed.
 */
export class SpatialResultBuffer implements Disposable {
	/** Number of valid entries in the result buffers. */
	public count = 0;
	/** Revision of the index against which the query was performed. */
	public revision = 0;
	/** Contiguous buffer of index-local handles. */
	public handles: Uint32Array;

	/**
	 * Allocates result storage with the requested initial capacity.
	 *
	 * @param capacity - Number of handles to reserve initially.
	 */
	constructor(capacity = 0) {
		assert(Number.isSafeInteger(capacity) && capacity >= 0, 'Invalid spatial result capacity');
		this.handles = new Uint32Array(capacity);
	}

	/**
	 * Starts a new query without allocating or clearing the result buffers.
	 *
	 * @param revision - Current published revision of the queried index.
	 */
	public reset(revision: number): void {
		this.count = 0;
		this.revision = revision;
	}

	/**
	 * Ensures space for at least the requested number of results.
	 *
	 * @remarks Growth is geometric and preserves the existing live handles.
	 * Calls within the allocated capacity reuse the existing buffer.
	 * @param capacity - Minimum number of entries required.
	 */
	public reserve(capacity: number): void {
		if (capacity <= this.handles.length) {
			return;
		}

		assert(Number.isSafeInteger(capacity), 'Invalid spatial result capacity');
		const handles = new Uint32Array(Math.max(capacity, this.handles.length * 2));
		handles.set(this.handles.subarray(0, this.count));
		this.handles = handles;
	}

	/**
	 * Releases the retained handle storage and clears the active result.
	 *
	 * @remarks Previously borrowed arrays remain valid while other references
	 * retain them. Subsequent queries may reserve storage again.
	 */
	public dispose(): void {
		this.count = 0;
		this.revision = 0;
		this.handles = new Uint32Array(0);
	}

	/**
	 * Releases the buffer through the disposable protocol.
	 */
	public [Symbol.dispose](): void {
		this.dispose();
	}
}
