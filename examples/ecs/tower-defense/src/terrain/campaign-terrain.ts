export const CAMPAIGN_SECTOR = 3;
export const BUILD_CELL_SIZE = 12;
export const CAMPAIGN_ROAD_ELEVATION = 20;
export const CAMPAIGN_ROAD_HALF_CELLS = 2;

// Grid columns advance along +X and rows along -Z. Y measures height above the battlefield.
export const CAMPAIGN_AREA = { column: 263, row: 92, columns: 50, rows: 44 } as const;
const turns = [
	[0, 37], [12, 37], [12, 26], [38, 26], [38, 14], [23, 14], [23, 6], [49, 6]
] as const;

export const cellCenter = (index: number): number => (index + 0.5) * BUILD_CELL_SIZE;

/** Returns the centerline from the west gate to the east stronghold. */
export const getCampaignRoad = () => turns.map(([column, row], index) => ({
	x: index === 0 ? CAMPAIGN_AREA.column * BUILD_CELL_SIZE
		: index === turns.length - 1 ? (CAMPAIGN_AREA.column + CAMPAIGN_AREA.columns) * BUILD_CELL_SIZE
		: cellCenter(CAMPAIGN_AREA.column + column),
	y: CAMPAIGN_ROAD_ELEVATION,
	z: -cellCenter(CAMPAIGN_AREA.row + row)
}));

/**
 * Tests whether a cell inside Ironwood belongs to one of the road segments.
 *
 * @param column - Battlefield grid column.
 * @param row - Battlefield grid row.
 * @returns True for the five-cell-wide corridors, including the corners.
 */
export const isCampaignRoadCell = (column: number, row: number): boolean => {
	const x = column - CAMPAIGN_AREA.column;
	const y = row - CAMPAIGN_AREA.row;
	const width = CAMPAIGN_ROAD_HALF_CELLS;
	for (let segment = 1; segment < turns.length; segment++) {
		const [fromX, fromY] = turns[segment - 1];
		const [toX, toY] = turns[segment];
		if (x >= Math.min(fromX, toX) - width && x <= Math.max(fromX, toX) + width
			&& y >= Math.min(fromY, toY) - width && y <= Math.max(fromY, toY) + width) {
			return true;
		}
	}

	return false;
};
