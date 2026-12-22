import { NIL_ID, resource } from '@dark-star/ecs';
import type { EntityId } from '@dark-star/ecs';

import { CAMPAIGN_AREA, isCampaignRoadCell } from '../terrain/campaign-terrain';

export const CellStatus = {
    Hidden: 0,
    Open: 1,
    Occupied: 2,
    Blocked: 3
} as const;

/** Owns campaign build occupancy for a main world. */
class CampaignBuildGrid {
    readonly #towers = new Map<number, EntityId>();

    /** Yields every grass cell for the placement overlay. */
    public get cells(): Iterable<readonly [number, number]> {
        return this.#buildCells();
    }

    /**
     * Checks the terrain and any tower already placed in a cell.
     *
     * @param column - Grid column.
     * @param row - Grid row.
     * @returns Whether the cell can currently receive a tower.
     */
    public status(column: number, row: number): number {
        const area = CAMPAIGN_AREA;
        if (
            !(
                column >= area.column &&
                column < area.column + area.columns &&
                row >= area.row &&
                row < area.row + area.rows
            ) ||
            isCampaignRoadCell(column, row)
        ) {
            return CellStatus.Blocked;
        }

        return this.#towers.has(this.#index(column, row)) ? CellStatus.Occupied : CellStatus.Open;
    }

    /** Returns the turret built in the given cell, if any. */
    public towerAt(column: number, row: number): EntityId {
        const { column: left, row: top, columns, rows } = CAMPAIGN_AREA;
        if (!(column >= left && row >= top && column < left + columns && row < top + rows)) {
            return NIL_ID;
        }

        return this.#towers.get(this.#index(column, row)) ?? NIL_ID;
    }

    /** Claims a cell after its tower has been created. */
    public occupy(column: number, row: number, tower: EntityId): void {
        this.#towers.set(this.#index(column, row), tower);
    }

    *#buildCells(): Iterable<readonly [number, number]> {
        const { column, row, columns, rows } = CAMPAIGN_AREA;
        for (let y = row; y < row + rows; y++) {
            for (let x = column; x < column + columns; x++) {
                if (!isCampaignRoadCell(x, y)) {
                    yield [x, y];
                }
            }
        }
    }

    #index(column: number, row: number): number {
        return (row - CAMPAIGN_AREA.row) * CAMPAIGN_AREA.columns + column - CAMPAIGN_AREA.column;
    }
}

export const BuildGrid = resource(() => new CampaignBuildGrid(), { mainThreadOnly: true });
