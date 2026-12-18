import { assert } from '@dark-star/ecs';

/**
 * Reusable result storage for queries that can match multiple indexed entities.
 *
 * @remarks
 * Handles are numeric references local to a spatial index and its published
 * revision. Resolve them through that index's `getEntity()` method before a
 * subsequent rebuild changes the revision. The first `count` elements are
 * valid results. Each thread or concurrent caller owns its own result storage.
 */
export class SpatialResults {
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
}

/**
 * Reusable destination for the closest intersection returned by a raycast.
 *
 * @remarks Read the values only after a successful raycast, while its index
 * revision is still current.
 */
export interface RayHit {
	/** Handle of the intersected entry in the queried index. */
	handle: number;
	/** Distance from the ray origin to its first intersection with the bounds. */
	distance: number;
}

/**
 * Reusable result storage for raycasts that return multiple intersections.
 */
export class RayResults extends SpatialResults {
	/** Intersection distances aligned with the handles in the active result prefix. */
	public distances: Float32Array;

	/**
	 * Allocates space for handles and their corresponding distances.
	 *
	 * @param capacity - Number of intersections to reserve initially.
	 */
	constructor(capacity = 0) {
		super(capacity);
		this.distances = new Float32Array(capacity);
	}

	/**
	 * Grows both buffers together, preserving their active entries.
	 *
	 * @param capacity - Minimum number of intersections required.
	 */
	public override reserve(capacity: number): void {
		if (capacity <= this.handles.length) {
			return;
		}

		assert(Number.isSafeInteger(capacity), 'Invalid spatial result capacity');
		const length = Math.max(capacity, this.handles.length * 2);
		const handles = new Uint32Array(length);
		const distances = new Float32Array(length);
		handles.set(this.handles.subarray(0, this.count));
		distances.set(this.distances.subarray(0, this.count));
		this.handles = handles;
		this.distances = distances;
	}
}
