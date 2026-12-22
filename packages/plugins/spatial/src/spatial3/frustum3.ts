import { assert } from '@dark-star/ecs';

import { SpatialPageResultBuffer } from '../query-results/spatial-page-result-buffer';

import { classifyBox } from './bounds3-geometry';
import type { SpatialQueries3 } from './spatial-structure3';

interface CoveredPage {
	query: number;
	count: number;
	membership: number;
	offset: number;
}

/**
 * Reusable frustum results for consumers that visit ECS pages in their own order.
 *
 * @remarks
 * A missing result can mean that the page was outside the frustum, absent
 * from the index, or excluded by a category filter. Only the first case
 * permits the caller to skip every row. Backends report complete coverage
 * through {@link coverPage} so that {@link findPage} can distinguish them.
 */
export class FrustumPages3 extends SpatialPageResultBuffer {
	readonly #tables = new Map<number, CoveredPage[]>();
	readonly #planes = new Float64Array(24);
	#query = 0;
	#padding = 0;

	/** Binds the reusable result storage to one thread-local spatial index. */
	public constructor(private readonly index: SpatialQueries3) {
		super();
	}

	/**
	 * Queries an index with six normalized inward-facing planes, expanded by
	 * the supplied distance. Padding lets a point index conservatively select
	 * spheres up to that radius. Test hits against the original planes.
	 * The optional mask filters categories before reporting page coverage.
	 */
	public query(planes: ArrayLike<number>, padding = 0, mask?: number): this {
		assert(planes.length === 24, 'Expected six frustum planes');
		assert(Number.isFinite(padding) && padding >= 0, 'Invalid frustum padding');
		this.#planes.set(planes);
		for (let offset = 3; offset < 24; offset += 4) {
			this.#planes[offset] += padding;
		}

		this.index.queryFrustumPages(this.#planes, mask, this);
		this.#padding = padding;
		return this;
	}

	/** Invalidates page lookups even when two queries use the same index revision. */
	public override reset(revision: number, padding = 0): void {
		super.reset(revision);
		this.#query++;
		this.#padding = padding;
	}

	/** Records the slot where this page's result will be written if it matches. */
	public override coverPage(tableId: number, pageId: number, count: number, membership: number): void {
		let pages = this.#tables.get(tableId);
		if (!pages) {
			pages = [];
			this.#tables.set(tableId, pages);
		}

		const page = (pages[pageId] ??= { query: 0, count: 0, membership: 0, offset: 0 });
		page.query = this.#query;
		page.count = count;
		page.membership = membership;
		page.offset = this.count;
	}

	/**
	 * Returns the matching result slot, -1 for a confirmed miss, or undefined
	 * when the index cannot safely reject rows. Supply the live page count,
	 * membership revision and required padding to guard against stale results.
	 */
	public findPage(
		tableId: number,
		pageId: number,
		count: number,
		membership: number,
		padding = 0
	): number | undefined {
		const page = this.#tables.get(tableId)?.[pageId];
		if (
			!page ||
			page.query !== this.#query ||
			page.count !== count ||
			page.membership !== membership ||
			padding > this.#padding
		) {
			return undefined;
		}

		const i = page.offset;
		if (i >= this.count || this.tableIds[i] !== tableId || this.pageIds[i] !== pageId) {
			return -1;
		}
		return this.membershipRevisions[i] === membership ? i : undefined;
	}

	/** Releases cached table and page identities together with the result columns. */
	public override dispose(): void {
		this.#tables.clear();
		super.dispose();
	}
}

/**
 * Classifies a box stored as minimum XYZ followed by maximum XYZ.
 * Returns -1 outside, zero inside, or the mask of intersecting planes.
 */
export const classifyFrustumBounds = (planes: ArrayLike<number>, bounds: ArrayLike<number>): number =>
	classifyBox(planes, bounds[0], bounds[1], bounds[2], bounds[3], bounds[4], bounds[5]);

/**
 * Compacts row indices against the intersecting planes of a page. Each pass
 * reads just the previous pass's survivors. The first pass reads contiguous
 * positions. Supply normalized planes, a {@link classifyFrustumBounds} result and one output
 * slot per sphere. Returns the number of surviving rows.
 */
export const filterFrustumSpheres = (
	planes: ArrayLike<number>,
	mask: number,
	{ x, y, z }: { x: ArrayLike<number>; y: ArrayLike<number>; z: ArrayLike<number> },
	radius: number,
	count: number,
	rows: Uint32Array
): number => {
	if (mask < 0) {
		return 0;
	}
	if (mask === 0) {
		for (let row = 0; row < count; row++) {
			rows[row] = row;
		}
		return count;
	}

	let first = true;
	while (mask && count) {
		const offset = (31 - Math.clz32(mask & -mask)) * 4;
		const nx = planes[offset];
		const ny = planes[offset + 1];
		const nz = planes[offset + 2];
		const d = planes[offset + 3];
		let write = 0;
		for (let i = 0; i < count; i++) {
			const row = first ? i : rows[i];
			rows[write] = row;
			write += Number(nx * x[row] + ny * y[row] + nz * z[row] + d >= -radius);
		}
		first = false;
		count = write;
		mask &= mask - 1;
	}
	return count;
};

/** Tests a sphere against the active normalized planes, including tangent spheres. */
export const sphereInFrustum = (
	planes: ArrayLike<number>,
	mask: number,
	x: number,
	y: number,
	z: number,
	radius: number
): boolean => {
	while (mask > 0) {
		const plane = (31 - Math.clz32(mask & -mask)) * 4;

		if (
			planes[plane] * x + planes[plane + 1] * y + planes[plane + 2] * z + planes[plane + 3] <
			-radius
		) {
			return false;
		}

		mask &= mask - 1;
	}

	return mask === 0;
};
