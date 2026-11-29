import { getRoad, offsetRoad, ROAD_HALF_WIDTH } from '../enemy-ai/path-data';
import type { PathWaypoint } from '../enemy-ai/path-data';

export const DEFENSE_HEIGHT = 22;
export const TERRACE_INSET = ROAD_HALF_WIDTH + 4;
export const TERRACE_OUTSET = ROAD_HALF_WIDTH + 62;

type Point = Pick<PathWaypoint, 'x' | 'y'>;

export type Terrace = readonly [innerStart: Point, innerEnd: Point, outerEnd: Point, outerStart: Point];

/**
 * Traces the raised ground on one side of a road.
 *
 * @param sector - Road index.
 * @param side - Direction of the offset from the road center.
 * @returns One terrace face per road segment.
 */
export const defenseTerraces = (sector: number, side: -1 | 1): readonly Terrace[] => {
	const road = getRoad(sector);
	const inner = offsetRoad(road, side * TERRACE_INSET);
	const outer = offsetRoad(road, side * TERRACE_OUTSET);

	return inner.slice(1).map((point, index) => [inner[index], point, outer[index + 1], outer[index]]);
};
