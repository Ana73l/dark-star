import type { SceneryBatch } from '../config/battlefield';

import { BUILD_CELL_SIZE } from './build-cells';
import {
	CAMPAIGN_AREA,
	CELLS_PER_TILE,
	TILE_SIZE,
	getCampaignRoad,
	isGrove,
	roadTile
} from './campaign-terrain';
import { DEFENSE_HEIGHT } from './defense-terrain';
import { createScenery } from './scenery';

const RIVER_INLET = { firstRow: 5, endRow: 9 };
const QUARTER_TURN = Math.PI / 2;
const ROAD_HEIGHT = DEFENSE_HEIGHT - 3;
const GROVE_RADIUS = 8;

/**
 * Lay out Ironwood once at startup. Local coordinates are measured east and
 * north from the southwest corner of the build grid. Convert them to world
 * coordinates when recording each instance so the renderer needs no map logic.
 */
export const createIronwood = (): SceneryBatch[] => {
	const west = CAMPAIGN_AREA.column * BUILD_CELL_SIZE;
	const south = CAMPAIGN_AREA.row * BUILD_CELL_SIZE;
	const columns = CAMPAIGN_AREA.columns / CELLS_PER_TILE;
	const rows = CAMPAIGN_AREA.rows / CELLS_PER_TILE;
	const road = getCampaignRoad();
	const entrance = -road[0].z - south;
	const exit = -road[road.length - 1].z - south;
	const bank = columns * TILE_SIZE;
	const inlet = (row: number) => row >= RIVER_INLET.firstRow && row < RIVER_INLET.endRow;
	const keep = bank + TILE_SIZE;

	const { random, place, trees, build } = createScenery(173, { west, south });

	for (let row = -6; row < rows + 6; row++) {
		for (let column = -8; column < columns + 9; column++) {
			const x = (column + 0.5) * TILE_SIZE;
			const north = (row + 0.5) * TILE_SIZE;
			// Leave a channel between the eastern bank and the fortified village.
			if (column === columns || (column === columns + 1 && inlet(row))) {
				continue;
			}

			const inside = column >= 0 && column < columns && row >= 0 && row < rows;
			const extension = (column === -1 && north === entrance) || (column === columns + 1 && north === exit);
			const tile = extension ? { model: 'path' as const, yaw: QUARTER_TURN } : roadTile(column, row);
			const rotation = tile?.yaw ?? Math.floor(random() * 4) * QUARTER_TURN;
			place(tile?.model ?? 'meadow', x, north, 1, rotation, DEFENSE_HEIGHT, 0.91 + random() * 0.07, true);

			if (inside) {
				if (isGrove(column, row)) {
					const angle = trees(x, north, GROVE_RADIUS, 24 + random() * 9);
					place('grass', x + GROVE_RADIUS, north - GROVE_RADIUS, 6, angle);
					place('shrub', x + GROVE_RADIUS, north + GROVE_RADIUS, 7, angle);
				}
				continue;
			}
			if (tile || (x > keep && x < keep + 165 && north > 0 && north < 300)) {
				continue;
			}

			if ((row < -3 || row >= rows + 3 || column < -5) && random() < 0.35) {
				place('mountain', x, north, 95 + random() * 80, rotation);
			} else {
				trees(x + random() * 18 - 9, north + random() * 18 - 9, 15, 30 + random() * 28);
				place('grass', x - 19, north + 16, 5 + random() * 5, rotation);
			}
		}
	}

	trees(-49, entrance, 14, 54);
	place('arch', -4, entrance, 34, QUARTER_TURN, ROAD_HEIGHT);
	place('bridge', bank + TILE_SIZE / 2, exit, TILE_SIZE);
	place('gate', keep + 5, exit, 56, -QUARTER_TURN, ROAD_HEIGHT);
	place('castle', keep + 88, exit, 98, -QUARTER_TURN);
	for (const side of [-1, 1]) {
		place('wall', keep + 6, exit + side * 48, 44, -QUARTER_TURN);
		place('watchtower', keep + 6, exit + side * 70, 19, -QUARTER_TURN);
		place('watchtower', -19, entrance + side * 23, 16, QUARTER_TURN);
	}
	place('mill', keep + 36, exit + 130, 39, -0.5);
	place('farm', keep + 86, exit + 163, 42, 0.2);
	place('cottages', keep + 109, exit + 103, 51, -0.7);
	for (let index = 0; index < 90; index++) {
		const north = (random() * (rows + 8) - 4) * TILE_SIZE;
		if (Math.abs(north - exit) > 22) {
			const east = index % 2 === 0;
			const shore = east ? keep + (inlet(north / TILE_SIZE) ? TILE_SIZE : 0) : bank;
			place('stone', shore + random() * 6 - 3, north, 8 + random() * 8, random() * Math.PI, ROAD_HEIGHT - 8);
		}
	}

	return build();
};
