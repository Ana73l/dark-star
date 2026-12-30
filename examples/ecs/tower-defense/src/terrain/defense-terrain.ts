import { GATE_SETBACK, offsetRoad, ROAD_HALF_WIDTH, type PathWaypoint } from '../enemy-ai/path-data';

export const DEFENSE_HEIGHT = 22;
export const MEADOW_HEIGHT = 16;
export const COURTYARD_HEIGHT = 19;
export const MOAT_HALF_WIDTH = 480;
export const TERRACE_INSET = ROAD_HALF_WIDTH + 4;
export const TERRACE_OUTSET = ROAD_HALF_WIDTH + 26;
export const BANK_OUTSET = TERRACE_OUTSET + 8;

const ROAD_SURFACE_OFFSET = -0.95;
const FOUNDATION_DEPTH = 7;

/**
 * Face a gate into the road. Move the entire row of buildings just beyond
 * the end of the lanes, including on roads that approach the gate diagonally.
 */
export const roadGate = (end: PathWaypoint, neighbor: PathWaypoint) => {
	const yaw = Math.atan2(neighbor.x - end.x, neighbor.z - end.z);
	const dx = Math.sin(yaw);
	const dz = Math.cos(yaw);

	return {
		yaw,
		height: end.y + ROAD_SURFACE_OFFSET,
		at: (across: number, behind = 0) => ({
			x: end.x - dx * (GATE_SETBACK + behind) + dz * across,
			z: end.z - dz * (GATE_SETBACK + behind) - dx * across
		})
	};
};

/**
 * Trace a strip along a stress road. The deck follows the creatures' elevation
 * while the cannon sites stay level. Extend the surface under both gatehouses.
 */
export const roadEdge = (road: readonly PathWaypoint[], offset: number, elevation?: number) => {
	const last = road.length - 1;
	const entrance = roadGate(road[0], road[1]);
	const exit = roadGate(road[last], road[last - 1]);
	const points = offsetRoad(road, offset).map(({ x, y, z }) => ({
		x, y: elevation ?? y + ROAD_SURFACE_OFFSET, z
	}));

	return [
		{ ...entrance.at(offset, FOUNDATION_DEPTH), y: elevation ?? entrance.height },
		...points,
		{ ...exit.at(-offset, FOUNDATION_DEPTH), y: elevation ?? exit.height }
	];
};
