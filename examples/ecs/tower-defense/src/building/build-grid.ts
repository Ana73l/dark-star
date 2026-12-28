import { NIL_ID, read, resource, type EntityId } from '@dark-star/ecs';

import type { BuildArea } from '../config/battlefield';
import { Battlefield } from '../config/battlefield.resource';

export const CellStatus = {
	Hidden: 0,
	Open: 1,
	Occupied: 2,
	Blocked: 3
} as const;

/** Track only the cells owned by the grid. Individual build pads are entities. */
class BuildGridState {
	readonly #area?: BuildArea;
	readonly #towers = new Map<number, EntityId>();

	public constructor(area?: BuildArea) {
		this.#area = area;
	}

	public get enabled(): boolean {
		return this.#area !== undefined;
	}

	/** Yield the buildable cells once when generating the placement overlay. */
	public get cells(): Iterable<readonly [number, number]> {
		return this.#buildCells();
	}

	/** Reject positions outside the map and terrain reserved for roads. */
	public status(column: number, row: number): number {
		if (!this.#contains(column, row) || this.#area!.blocked(column, row)) {
			return CellStatus.Blocked;
		}

		return this.#towers.has(this.#index(column, row)) ? CellStatus.Occupied : CellStatus.Open;
	}

	/** Return the selected turret, or NIL_ID for vacant and out-of-bounds cells. */
	public towerAt(column: number, row: number): EntityId {
		if (!this.#contains(column, row)) {
			return NIL_ID;
		}
		return this.#towers.get(this.#index(column, row)) ?? NIL_ID;
	}

	/** Reserve a validated cell immediately so a second request cannot buy it again. */
	public occupy(column: number, row: number, tower: EntityId): void {
		this.#towers.set(this.#index(column, row), tower);
	}

	*#buildCells(): Iterable<readonly [number, number]> {
		if (!this.#area) {
			return;
		}
		const { column, row, columns, rows, blocked } = this.#area;
		for (let y = row; y < row + rows; y++) {
			for (let x = column; x < column + columns; x++) {
				if (!blocked(x, y)) {
					yield [x, y];
				}
			}
		}
	}

	#contains(column: number, row: number): boolean {
		const area = this.#area;
		return (
			!!area &&
			column >= area.column &&
			column < area.column + area.columns &&
			row >= area.row &&
			row < area.row + area.rows
		);
	}

	#index(column: number, row: number): number {
		const { column: left, row: top, columns } = this.#area!;
		return (row - top) * columns + column - left;
	}
}

export const BuildGrid = resource(
	[read(Battlefield)],
	(preset) => new BuildGridState(preset.buildArea),
	{ mainThreadOnly: true }
);
