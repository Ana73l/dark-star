import { BUILD_CELL_SIZE, cellCenter } from './build-cells';

export const CAMPAIGN_ROAD_ELEVATION = 20;
export const CELLS_PER_TILE = 5;
export const TILE_SIZE = CELLS_PER_TILE * BUILD_CELL_SIZE;

// Grid columns advance along +X and rows along -Z. Y measures height above the battlefield.
export const CAMPAIGN_AREA = { column: 263, row: 92, columns: 50, rows: 45 } as const;

const center = (tile: number) => tile * CELLS_PER_TILE + Math.floor(CELLS_PER_TILE / 2);

// Tile centers define the switchbacks. Extend the first and last straights to the map edges.
const turns = [
	[0, 7], [2, 7], [2, 5], [7, 5], [7, 3], [4, 3], [4, 1], [9, 1]
].map(([column, row]) => [center(column), center(row)] as const);

const groves = [
	[0, 1], [0, 4], [0, 6], [1, 1], [1, 4], [1, 6], [2, 0], [2, 3], [3, 2], [3, 8],
	[4, 8], [5, 6], [6, 2], [6, 6], [7, 7], [8, 4], [8, 7], [9, 6], [9, 5], [9, 0]
] as const;

/** The same groups of trees and rocks reserve their footprints in the placement grid. */
export const isGrove = (column: number, row: number): boolean =>
	groves.some(([x, y]) => column === x && row === y);

/** Project the centers of the reserved grove tiles into world space for the minimap. */
export const getCampaignGroves = () => groves.map(([column, row]) => ({
	x: cellCenter(CAMPAIGN_AREA.column + center(column)),
	z: -cellCenter(CAMPAIGN_AREA.row + center(row))
}));

// Offsets and deck rise at the four slope changes of the 60-unit bridge.
const bridgeProfile = [[8.64, 4.75], [22.18, 9.05], [37.82, 9.05], [51.36, 4.75], [TILE_SIZE, 0]] as const;

/** Follow the tile centerline to the river and carry each lane over the bridge to the east gate. */
export const getCampaignRoad = () => {
	const road = turns.map(([column, row], index) => ({
		x: index === 0 ? CAMPAIGN_AREA.column * BUILD_CELL_SIZE
			: index === turns.length - 1 ? (CAMPAIGN_AREA.column + CAMPAIGN_AREA.columns) * BUILD_CELL_SIZE
			: cellCenter(CAMPAIGN_AREA.column + column),
		y: CAMPAIGN_ROAD_ELEVATION,
		z: -cellCenter(CAMPAIGN_AREA.row + row)
	}));
	const bank = road[road.length - 1];
	for (const [offset, rise] of bridgeProfile) {
		road.push({ x: bank.x + offset, y: bank.y + rise, z: bank.z });
	}

	return road;
};

/** A road occupies the middle build cell of each tile, including the two arms of a bend. */
const onRoad = (x: number, y: number): boolean => {
	for (let segment = 1; segment < turns.length; segment++) {
		const [fromX, fromY] = turns[segment - 1];
		const [toX, toY] = turns[segment];
		const left = segment === 1 ? 0 : Math.min(fromX, toX);
		const right = segment === turns.length - 1 ? CAMPAIGN_AREA.columns - 1 : Math.max(fromX, toX);
		if (x >= left && x <= right && y >= Math.min(fromY, toY) && y <= Math.max(fromY, toY)) {
			return true;
		}
	}

	return false;
};

/** Select a tile by its connecting edges. The unrotated bend opens toward +X and +Z. */
export const roadTile = (column: number, row: number) => {
	const x = center(column);
	const y = center(row);
	if (!onRoad(x, y)) {
		return;
	}

	const north = onRoad(x, y + 1);
	const south = onRoad(x, y - 1);
	if (north === south) {
		return { model: 'path' as const, yaw: north ? 0 : Math.PI / 2 };
	}

	const east = onRoad(x + 1, y);
	return { model: 'bend' as const, yaw: north ? (east ? Math.PI / 2 : Math.PI) : (east ? 0 : -Math.PI / 2) };
};

/** Reserve the road and the central three-by-three cells of each grove for scenery. */
export const isCampaignBlocked = (column: number, row: number): boolean => {
	const x = column - CAMPAIGN_AREA.column;
	const y = row - CAMPAIGN_AREA.row;
	const tileX = Math.floor(x / CELLS_PER_TILE);
	const tileY = Math.floor(y / CELLS_PER_TILE);
	return onRoad(x, y) || (
		isGrove(tileX, tileY) &&
		Math.abs(x - center(tileX)) <= 1 &&
		Math.abs(y - center(tileY)) <= 1
	);
};
