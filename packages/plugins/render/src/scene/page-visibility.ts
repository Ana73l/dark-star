import { classifyFrustumBounds } from '@dark-star/spatial';

import type { MeshRows } from '../renderer.resource';
import type { ModelSelection } from './mesh-pages';

type PositionColumns = NonNullable<ReturnType<MeshRows['getPage']>>[2];

/** Scratch local to a partition. Camera layers can visit pages in a different order. */
export class PageBounds {
	readonly #scratch = new Float64Array(6);
	readonly #cache: Float64Array[] = [];
	#pass = 0;

	/** Invalidate cached boxes before selecting the next frame's camera layers. */
	public begin(): void {
		this.#pass++;
	}

	/**
	 * A small sample that straddles the frustum rules out whole-page acceptance
	 * and rejection. Skip the remaining scan in that case and test every sphere.
	 * A sample is never used to reject a row or choose its LOD.
	 */
	public measure(
		position: PositionColumns,
		count: number,
		radius: number,
		planes: Float32Array,
		key: number
	): Float64Array | undefined {
		if (key >= 0) {
			// Cache one complete box per source page for all cameras in this pass.
			const bounds = this.#cache[key] ??= new Float64Array(7);
			if (bounds[6] !== this.#pass) {
				measurePageBounds(bounds, position, count, radius);
				bounds[6] = this.#pass;
			}
			return bounds;
		}

		if (count >= 256) {
			measurePageBounds(this.#scratch, position, 16, radius);
			if (classifyFrustumBounds(planes, this.#scratch) > 0) {
				return;
			}
		}

		measurePageBounds(this.#scratch, position, count, radius);
		return this.#scratch;
	}
}

/**
 * Enclose the mesh spheres of a complete page, including its largest scaled LOD.
 * Each partition reuses its own scratch space, so views can visit the same page
 * in different partitions without sharing writes.
 */
function measurePageBounds(
	bounds: Float64Array,
	position: PositionColumns,
	count: number,
	radius: number
): void {
	const { x, y, z } = position;
	let minX = Infinity;
	let minY = Infinity;
	let minZ = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	let maxZ = -Infinity;
	for (let row = 0; row < count; row++) {
		const px = x[row];
		const py = y[row];
		const pz = z[row];
		minX = Math.min(minX, px);
		minY = Math.min(minY, py);
		minZ = Math.min(minZ, pz);
		maxX = Math.max(maxX, px);
		maxY = Math.max(maxY, py);
		maxZ = Math.max(maxZ, pz);
	}

	bounds[0] = minX - radius;
	bounds[1] = minY - radius;
	bounds[2] = minZ - radius;
	bounds[3] = maxX + radius;
	bounds[4] = maxY + radius;
	bounds[5] = maxZ + radius;
}

/**
 * Return a common distance LOD for every point inside the page bounds.
 * Zero selects the base mesh. A threshold inside the distance interval
 * returns -1 so individual rows still resolve their exact level. Equality
 * belongs to the coarser level, just as in the per-instance distance test.
 */
export function pageLod(
	bounds: Float64Array,
	eye: Float32Array | undefined,
	selection: ModelSelection
): number {
	if (selection.projected) {
		return -1;
	}

	let nearest = 0;
	let farthest = 0;
	for (let axis = 0; axis < 3; axis++) {
		const origin = eye?.[axis] ?? 0;
		const low = bounds[axis] - origin;
		const high = bounds[axis + 3] - origin;
		const near = Math.max(0, low, -high);
		const far = Math.max(-low, high);
		nearest += near * near;
		farthest += far * far;
	}

	const { alternatives } = selection;
	for (let i = 0; i < alternatives.length; i++) {
		const threshold = alternatives[i].threshold;
		if (farthest < threshold) {
			return i;
		}
		if (!(nearest >= threshold)) {
			return -1;
		}
	}
	return alternatives.length;
}
