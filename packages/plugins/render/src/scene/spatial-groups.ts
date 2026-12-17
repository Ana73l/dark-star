import { OUTSIDE_FRUSTUM } from '../matrix';

const ROWS_PER_GROUP = 64;
/** @internal Small pages can test their intersecting instances directly. */
export const MIN_GROUPED_ROWS = ROWS_PER_GROUP * 2;

export interface SpatialGroup {
	readonly start: number;
	readonly end: number;
	readonly bounds: Float64Array;
	planeMask: number;
}

type Positions = { x: ArrayLike<number>; y: ArrayLike<number>; z: ArrayLike<number> };

/** Partitions a page into spatially coherent row ranges without moving ECS data. */
export class SpatialGroups {
	public readonly order: Uint32Array;
	public readonly groups: SpatialGroup[] = [];
	/** Whether group visibility still reflects the last pass over this page. */
	public active = false;
	#needsRefit = false;

	public constructor(positions: Positions, count: number, radius: number) {
		this.order = new Uint32Array(count);

		for (let row = 0; row < count; row++) {
			this.order[row] = row;
		}

		const pending: [number, number][] = [[0, count]];
		const bounds = new Float64Array(6);

		while (pending.length !== 0) {
			const [start, end] = pending.pop()!;
			this.#bounds(positions, bounds, start, end, 0);
			const x = bounds[3] - bounds[0];
			const y = bounds[4] - bounds[1];
			const z = bounds[5] - bounds[2];
			const axis = x >= y && x >= z ? 0 : y >= z ? 1 : 2;
			const middle = (bounds[axis] + bounds[axis + 3]) * 0.5;

			if (end - start > ROWS_PER_GROUP && Number.isFinite(middle)) {
				const column = axis === 0 ? positions.x : axis === 1 ? positions.y : positions.z;
				const split = this.#partition(column, start, end, middle);

				if (split !== start && split !== end) {
					pending.push([split, end], [start, split]);
					continue;
				}
			}

			this.groups.push({
				start,
				end,
				bounds: new Float64Array([
					bounds[0] - radius,
					bounds[1] - radius,
					bounds[2] - radius,
					bounds[3] + radius,
					bounds[4] + radius,
					bounds[5] + radius
				]),
				planeMask: OUTSIDE_FRUSTUM
			});
		}
	}

	/** Marks the bounds for refresh the next time this page needs spatial culling. */
	public invalidate(): void {
		this.#needsRefit = true;
	}

	public refit(positions: Positions, radius: number): void {
		if (!this.#needsRefit) {
			return;
		}

		for (const group of this.groups) {
			this.#bounds(positions, group.bounds, group.start, group.end, radius);
		}

		this.#needsRefit = false;
	}

	#partition(column: ArrayLike<number>, start: number, end: number, middle: number): number {
		const order = this.order;
		let left = start;
		let right = end - 1;

		while (left <= right) {
			const row = order[left];

			if (column[row] < middle) {
				left++;
			} else {
				order[left] = order[right];
				order[right--] = row;
			}
		}

		return left;
	}

	#bounds(
		positions: Positions,
		bounds: Float64Array,
		start: number,
		end: number,
		radius: number
	): void {
		const { x, y, z } = positions;
		const order = this.order;
		let minX = Infinity;
		let minY = Infinity;
		let minZ = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		let maxZ = -Infinity;

		for (let index = start; index < end; index++) {
			const row = order[index];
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
}
