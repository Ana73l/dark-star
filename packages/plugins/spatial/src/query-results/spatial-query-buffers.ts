import { assert } from '@dark-star/ecs';
import type { EntityId } from '@dark-star/ecs';

import { SpatialResultBuffer } from './spatial-result-buffer';
import { SpatialBatchResultBuffer } from './spatial-batch-result-buffer';
import { SpatialPageResultBuffer } from './spatial-page-result-buffer';
import { SpatialPairResultBuffer } from './spatial-pair-result-buffer';
import { RayResultBuffer } from './ray-result-buffer';
import type { RayHit } from './ray-result-buffer';

/**
 * Writable destination for a batch of full entity IDs.
 *
 * @remarks A `BigUint64Array` or writable ECS entity ID field column
 * can receive the results directly. The query's active count determines
 * how many entries are written.
 */
export interface SpatialEntityColumn {
	/** Entity ID at the corresponding input query row. */
	[index: number]: EntityId;
}

/**
 * Reusable query destinations owned by one spatial structure instance.
 *
 * @remarks
 * Spatial structure implementations can retain this collection and use its
 * buffers as the default output of their query methods. Each ECS thread
 * constructs its own structure and buffer collection. All storage grows on
 * demand, and subsequent queries reuse its capacity. Reset a result buffer
 * to the current index revision before writing results.
 *
 * The default destinations may be overwritten by later queries. Callers can
 * supply separate output buffers when they need to retain results. Dispose
 * this collection when disposing its owning spatial structure to release
 * all retained default query storage.
 */
export class SpatialQueryBuffers implements Disposable {
	/** Destination for radius, axis-aligned bounds, and frustum queries. */
	public readonly matches = new SpatialResultBuffer();
	/** Destination for batched radius and axis-aligned bounds queries. */
	public readonly batch = new SpatialBatchResultBuffer();
	/** Destination for radius, axis-aligned bounds and frustum queries grouped by ECS page. */
	public readonly pages = new SpatialPageResultBuffer();
	/** Destination for overlapping-pair queries. */
	public readonly pairs = new SpatialPairResultBuffer();
	/** Destination for raycasts returning all intersections. */
	public readonly rays = new RayResultBuffer();
	/** Destination for a raycast returning the closest intersection. */
	public readonly hit: RayHit = { handle: 0, distance: 0 };
	/** Backing storage reused by nearest-entity batch queries. */
	#nearest = new BigUint64Array(0);

	/**
	 * Reserves a reusable destination for one nearest entity ID per query.
	 *
	 * @remarks The first `count` entries are the active output. The backing
	 * array grows geometrically and may have additional capacity. A nearest
	 * batch writes every active entry, including misses, so growth discards
	 * the previous contents.
	 *
	 * @param count - Number of nearest-entity queries in the batch.
	 * @returns The reusable entity ID array.
	 */
	public nearest(count: number): BigUint64Array {
		assert(Number.isSafeInteger(count) && count >= 0, 'Invalid spatial nearest query count');
		if (count > this.#nearest.length) {
			this.#nearest = new BigUint64Array(Math.max(count, this.#nearest.length * 2));
		}

		return this.#nearest;
	}

	/**
	 * Releases the retained capacity of each query destination.
	 *
	 * @remarks Clears the active results and nearest-entity storage. An owning
	 * resource should invoke this method during its disposal hook.
	 */
	public dispose(): void {
		this.matches.dispose();
		this.batch.dispose();
		this.pages.dispose();
		this.pairs.dispose();
		this.rays.dispose();
		this.hit.handle = 0;
		this.hit.distance = 0;
		this.#nearest = new BigUint64Array(0);
	}

	/**
	 * Releases all query destinations through the disposable protocol.
	 */
	public [Symbol.dispose](): void {
		this.dispose();
	}
}
