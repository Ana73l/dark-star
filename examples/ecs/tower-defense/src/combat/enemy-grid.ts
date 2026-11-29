import { assert, NIL_ID, resource } from '@dark-star/ecs';
import type { EntityId, ResourceChanges, ResourceLifecycle, ResourcePartitions } from '@dark-star/ecs';

import { BATTLEFIELD_HEIGHT, BATTLEFIELD_WIDTH } from '../enemy-ai/path-data';

const CELL_SIZE = 28;
const CELLS_PER_AXIS = Math.ceil(Math.max(BATTLEFIELD_WIDTH, BATTLEFIELD_HEIGHT) / CELL_SIZE);
const CELL_COUNT = CELLS_PER_AXIS ** 2;
const MAX_PARTITIONS = 8;
const ROWS_PER_PARTITION = 32_768;
// The layout header holds the enemy count and the active partition count.
const HEADER_WORDS = 2;
const ENTRY_BYTES = BigUint64Array.BYTES_PER_ELEMENT + 3 * Float32Array.BYTES_PER_ELEMENT
	+ Uint32Array.BYTES_PER_ELEMENT;
const SNAPSHOT_BYTES = ENTRY_BYTES - Uint32Array.BYTES_PER_ELEMENT + Uint16Array.BYTES_PER_ELEMENT;

type EnemyBatches = Iterable<readonly [
	count: number,
	ids: { readonly [row: number]: EntityId },
	positions: {
		readonly x: { readonly [row: number]: number };
		readonly y: { readonly [row: number]: number };
		readonly z: { readonly [row: number]: number };
	}
]>;

type GridBuffers = {
	readonly layout: ArrayBufferLike;
	readonly entries: ArrayBufferLike;
	readonly snapshot: ArrayBufferLike;
};

type GridPartition = {
	count(enemies: EnemyBatches): void;
	pack(): void;
};

const allocateBuffer = (bytes: number): ArrayBufferLike =>
	typeof SharedArrayBuffer === 'function' ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes);

// Visit the center first, then alternate sides: 0, -1, 1, -2, 2.
const offsetFromCenter = (step: number): number => {
	const distance = Math.ceil(step / 2);

	return step % 2 === 0 ? distance : -distance;
};

/**
 * A packed snapshot of enemy positions built by counting and packing disjoint ranges.
 */
class EnemySpatialGrid implements ResourceLifecycle, ResourceChanges<GridBuffers> {
	/**
	 * Stable partition collection shared by the count and pack systems.
	 */
	public readonly partitions: ResourcePartitions<GridPartition>;

	#layout!: Uint32Array;
	#cellOffsets!: Uint32Array;
	#partitionOffsets!: Uint32Array;
	#ids!: BigUint64Array;
	#x!: Float32Array;
	#y!: Float32Array;
	#z!: Float32Array;
	#order!: Uint32Array;
	#snapshotIds!: BigUint64Array;
	#snapshotX!: Float32Array;
	#snapshotY!: Float32Array;
	#snapshotZ!: Float32Array;
	#enemyCells!: Uint16Array;
	#pending?: GridBuffers;

	constructor() {
		const regions = Array.from({ length: MAX_PARTITIONS }, (_, index): GridPartition => ({
			count: (enemies) => this.#countCells(index, enemies),
			pack: () => this.#packCells(index)
		}));
		const grid = this;
		this.partitions = {
			get length() {
				return grid.#layout[1];
			},
			at(index) {
				return regions[index];
			}
		};
	}

	/**
	 * Allocates the initial grid on the main thread.
	 */
	public init(): void {
		this.#allocateEntries(256);
	}

	/**
	 * Publishes backing buffers at startup and when entry capacity grows.
	 *
	 * @returns The buffers to bind on workers, if they changed.
	 */
	public drainChanges(): GridBuffers | undefined {
		const buffers = this.#pending;
		this.#pending = undefined;

		return buffers;
	}

	/**
	 * Binds local views over the shared grid buffers.
	 *
	 * @param buffers - Shared layout, packed entries, and temporary enemy snapshot.
	 */
	public applyChanges({ layout, entries, snapshot }: GridBuffers): void {
		const capacity = entries.byteLength / ENTRY_BYTES;
		const idBytes = capacity * BigUint64Array.BYTES_PER_ELEMENT;
		const positionBytes = capacity * Float32Array.BYTES_PER_ELEMENT;
		const tailOffset = idBytes + 3 * positionBytes;
		const offsetsStart = HEADER_WORDS * Uint32Array.BYTES_PER_ELEMENT;
		const partitionStart = offsetsStart + (CELL_COUNT + 1) * Uint32Array.BYTES_PER_ELEMENT;

		this.#layout = new Uint32Array(layout, 0, HEADER_WORDS);
		this.#cellOffsets = new Uint32Array(layout, offsetsStart, CELL_COUNT + 1);
		this.#partitionOffsets = new Uint32Array(layout, partitionStart);
		this.#ids = new BigUint64Array(entries, 0, capacity);
		this.#x = new Float32Array(entries, idBytes, capacity);
		this.#y = new Float32Array(entries, idBytes + positionBytes, capacity);
		this.#z = new Float32Array(entries, idBytes + 2 * positionBytes, capacity);
		this.#order = new Uint32Array(entries, tailOffset, capacity);
		this.#snapshotIds = new BigUint64Array(snapshot, 0, capacity);
		this.#snapshotX = new Float32Array(snapshot, idBytes, capacity);
		this.#snapshotY = new Float32Array(snapshot, idBytes + positionBytes, capacity);
		this.#snapshotZ = new Float32Array(snapshot, idBytes + 2 * positionBytes, capacity);
		this.#enemyCells = new Uint16Array(snapshot, tailOffset, capacity);
	}

	/**
	 * Reserves capacity and chooses how many enemy row ranges to process this tick.
	 *
	 * @param enemies - Enemy batches counted before workers start the rebuild.
	 */
	public prepare(enemies: EnemyBatches, active: boolean): void {
		if (!active) {
			this.#layout[0] = this.#layout[1] = 0;
			return;
		}

		let enemyCount = 0;
		for (const [count] of enemies) {
			enemyCount += count;
		}

		if (enemyCount > this.#ids.length) {
			this.#allocateEntries(2 ** Math.ceil(Math.log2(enemyCount)));
		}

		this.#layout[0] = enemyCount;
		this.#layout[1] = Math.min(MAX_PARTITIONS, Math.ceil(enemyCount / ROWS_PER_PARTITION));
	}

	/**
	 * Turns cell counts into the write range owned by each partition.
	 */
	public assignOffsets(): void {
		const offsets = this.#cellOffsets;
		const partitionOffsets = this.#partitionOffsets;
		const partitionCount = this.#layout[1];
		if (partitionCount === 0) {
			return;
		}
		let next = 0;
		for (let cell = 0; cell < CELL_COUNT; cell++) {
			offsets[cell] = next;
			for (let partition = 0; partition < partitionCount; partition++) {
				const index = partition * CELL_COUNT + cell;
				const count = partitionOffsets[index];
				partitionOffsets[index] = next;
				next += count;
			}
		}

		offsets[CELL_COUNT] = next;
		assert(next === this.#layout[0], 'Grid partitions must cover all planned enemies');
	}

	/**
	 * Finds the nearest enemy in range, breaking ties in enemy query order.
	 * The ground-plane grid prunes cells. Exact distances include elevation.
	 *
	 * @param x - Center X coordinate in world units.
	 * @param y - Center Y coordinate in world units.
	 * @param z - Center elevation in world units.
	 * @param radius - Inclusive search radius in world units.
	 * @returns The enemy ID, or the nil ID when no enemy is in range.
	 */
	public nearest(x: number, y: number, z: number, radius: number): EntityId {
		if (this.#layout[0] === 0) {
			return NIL_ID;
		}

		const range = Math.abs(radius);
		const firstColumn = this.#cellCoordinate(x - range);
		const lastColumn = this.#cellCoordinate(x + range);
		const firstRow = this.#cellCoordinate(y - range);
		const lastRow = this.#cellCoordinate(y + range);
		const centerColumn = this.#cellCoordinate(x);
		const centerRow = this.#cellCoordinate(y);
		const columnReach = Math.max(centerColumn - firstColumn, lastColumn - centerColumn);
		const rowReach = Math.max(centerRow - firstRow, lastRow - centerRow);

		const offsets = this.#cellOffsets;
		const positionsX = this.#x;
		const positionsY = this.#y;
		const positionsZ = this.#z;
		const order = this.#order;
		let bestEntry = -1;
		let bestDistance = range * range;
		let bestOrder = Infinity;

		// A nearby match tightens the distance bound early and rules out farther cells.
		for (let rowStep = 0; rowStep <= 2 * rowReach; rowStep++) {
			const row = centerRow + offsetFromCenter(rowStep);
			if (row < firstRow || row > lastRow) {
				continue;
			}

			const cellY = this.#distanceToCell(y, row);
			const cellDistanceY = cellY * cellY;
			if (cellDistanceY > bestDistance) {
				continue;
			}

			for (let columnStep = 0; columnStep <= 2 * columnReach; columnStep++) {
				const column = centerColumn + offsetFromCenter(columnStep);
				if (column < firstColumn || column > lastColumn) {
					continue;
				}

				const cell = row * CELLS_PER_AXIS + column;
				const end = offsets[cell + 1];
				const start = offsets[cell];
				if (start === end) {
					continue;
				}

				const cellX = this.#distanceToCell(x, column);
				if (cellX * cellX + cellDistanceY > bestDistance) {
					continue;
				}

				for (let entry = start; entry < end; entry++) {
					const dx = positionsX[entry] - x;
					const dy = positionsY[entry] - y;
					const dz = positionsZ[entry] - z;
					const distance = dx * dx + dy * dy + dz * dz;
					if (distance < bestDistance || (distance === bestDistance && order[entry] < bestOrder)) {
						bestEntry = entry;
						bestDistance = distance;
						bestOrder = order[entry];
					}
				}
			}
		}

		return bestEntry < 0 ? NIL_ID : this.#ids[bestEntry];
	}

	/**
	 * Captures one range of enemy rows and its private histogram.
	 *
	 * @param partition - Region assigned by the partitioned system.
	 * @param enemies - The same read-only query over the mirrored registry on each thread.
	 */
	#countCells(partition: number, enemies: EnemyBatches): void {
		const [enemyCount, partitionCount] = this.#layout;
		const start = Math.floor(partition * enemyCount / partitionCount);
		const end = Math.floor((partition + 1) * enemyCount / partitionCount);
		const histogram = partition * CELL_COUNT;
		const counts = this.#partitionOffsets;
		counts.fill(0, histogram, histogram + CELL_COUNT);

		let batchStart = 0;
		for (const [count, ids, { x, y, z }] of enemies) {
			const firstRow = Math.max(0, start - batchStart);
			const lastRow = Math.min(count, end - batchStart);
			for (let row = firstRow; row < lastRow; row++) {
				const order = batchStart + row;
				const positionX = x[row];
				const positionY = y[row];
				const cell = this.#cellIndex(positionX, positionY);
				this.#snapshotIds[order] = ids[row];
				this.#snapshotX[order] = positionX;
				this.#snapshotY[order] = positionY;
				this.#snapshotZ[order] = z[row];
				this.#enemyCells[order] = cell;
				counts[histogram + cell]++;
			}

			batchStart += count;
			if (batchStart >= end) {
				break;
			}
		}
	}

	/**
	 * Copies captured positions into the cell ranges reserved for one partition.
	 *
	 * @param partition - Region whose write ranges were assigned during the prefix sum.
	 */
	#packCells(partition: number): void {
		const [enemyCount, partitionCount] = this.#layout;
		const start = Math.floor(partition * enemyCount / partitionCount);
		const end = Math.floor((partition + 1) * enemyCount / partitionCount);
		const histogram = partition * CELL_COUNT;
		const offsets = this.#partitionOffsets;

		for (let order = start; order < end; order++) {
			const entry = offsets[histogram + this.#enemyCells[order]]++;
			this.#ids[entry] = this.#snapshotIds[order];
			this.#x[entry] = this.#snapshotX[order];
			this.#y[entry] = this.#snapshotY[order];
			this.#z[entry] = this.#snapshotZ[order];
			this.#order[entry] = order;
		}
	}

	#allocateEntries(capacity: number): void {
		const layoutWords = HEADER_WORDS + CELL_COUNT + 1 + MAX_PARTITIONS * CELL_COUNT;
		const layout = this.#layout?.buffer ?? allocateBuffer(layoutWords * Uint32Array.BYTES_PER_ELEMENT);
		const entries = allocateBuffer(capacity * ENTRY_BYTES);
		const snapshot = allocateBuffer(capacity * SNAPSHOT_BYTES);
		const buffers = { layout, entries, snapshot };

		this.applyChanges(buffers);
		this.#pending = buffers;
	}

	#cellCoordinate(position: number): number {
		return Math.max(0, Math.min(CELLS_PER_AXIS - 1, Math.floor(position / CELL_SIZE)));
	}

	#cellIndex(x: number, y: number): number {
		return this.#cellCoordinate(y) * CELLS_PER_AXIS + this.#cellCoordinate(x);
	}

	#distanceToCell(position: number, cell: number): number {
		// Border cells also hold enemies outside the grid bounds.
		const min = cell === 0 ? -Infinity : cell * CELL_SIZE;
		const max = cell === CELLS_PER_AXIS - 1 ? Infinity : (cell + 1) * CELL_SIZE;

		return Math.max(0, min - position, position - max);
	}
}

/**
 * Position snapshot used by tower targeting and projectile hits.
 */
export const EnemyGrid = resource(() => new EnemySpatialGrid(), { mainThreadOnly: false });

/**
 * Jobs for the same enemy row ranges in the count and pack stages.
 */
export const EnemyGridPartitions = EnemyGrid.partition((grid) => grid.partitions);
