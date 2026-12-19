import { assert } from '@dark-star/ecs';

import { SpatialResultBuffer } from './spatial-result-buffer';

/**
 * Reusable destination for the closest intersection returned by a raycast.
 *
 * @remarks A raycast returns a hit when it intersects indexed bounds. The
 * default hit is reusable and may be overwritten by a subsequent raycast.
 * Resolve its handle while the index revision is still current.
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
export class RayResultBuffer extends SpatialResultBuffer {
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

	/**
	 * Releases both the handle and intersection-distance storage.
	 */
	public override dispose(): void {
		super.dispose();
		this.distances = new Float32Array(0);
	}
}
