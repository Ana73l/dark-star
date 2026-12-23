import { getCampaignRoad } from '../terrain/campaign-terrain';
import { rotationFromAngles } from '../transforms/rotation';
import type { Quaternion } from '../transforms/rotation';

export type PathWaypoint = Readonly<{ x: number; y: number; z: number }>;

export const BATTLEFIELD_WIDTH = 4096;
export const BATTLEFIELD_DEPTH = 3072;
export const ENEMY_SPEED = 10;
export const LANES_PER_ROAD = 36;
export const LANE_SPACING = 4;
export const ROAD_HALF_WIDTH = LANES_PER_ROAD * LANE_SPACING / 2 + 2;

export const SECTOR_NAMES = [
	'North Gate', 'High Pass', 'Stonebridge', 'Ironwood', 'River Watch', 'Windbreak', 'South Ridge', 'Lowlands'
] as const;

type EnemyPath = Readonly<{
	waypoints: readonly DirectedWaypoint[];
	distances: readonly number[];
	length: number;
}>;

// The heading at a waypoint describes the segment leading to it.
type DirectedWaypoint = PathWaypoint & Readonly<{ rotation: Readonly<Quaternion> }>;

const definePath = (waypoints: readonly PathWaypoint[]): EnemyPath => {
	const distances = [0];
	const directed: DirectedWaypoint[] = [{ ...waypoints[0], rotation: rotationFromAngles(0, 0) }];
	let length = 0;
	for (let index = 1; index < waypoints.length; index++) {
		const from = waypoints[index - 1];
		const to = waypoints[index];
		const dx = to.x - from.x;
		const dy = to.y - from.y;
		const dz = to.z - from.z;
		const horizontal = Math.hypot(dx, dz);
		length += Math.hypot(horizontal, dy);
		distances.push(length);
		directed.push({ ...to, rotation: rotationFromAngles(Math.atan2(dx, dz), Math.atan2(dy, horizontal)) });
	}

	return { waypoints: directed, distances, length };
};

/**
 * Offsets a road from its center line while keeping the lanes parallel through turns.
 *
 * @param waypoints - World-space waypoints of the center line.
 * @param offset - Signed cross-road distance to the new line.
 * @returns Waypoints with mitered corners on the new line.
 */
export const offsetRoad = (waypoints: readonly PathWaypoint[], offset: number): readonly PathWaypoint[] =>
	waypoints.map((point, index) => {
		const previous = waypoints[Math.max(0, index - 1)];
		const next = waypoints[Math.min(index + 1, waypoints.length - 1)];
		const before = index > 0 ? previous : point;
		const after = index > 0 ? point : next;
		const firstLength = Math.hypot(after.x - before.x, after.z - before.z);
		const secondLength = index + 1 < waypoints.length ? Math.hypot(next.x - point.x, next.z - point.z) : firstLength;
		// Cross the up vector with each segment to get its horizontal left normal.
		const firstX = (after.z - before.z) / firstLength;
		const firstZ = (before.x - after.x) / firstLength;
		const secondX = index + 1 < waypoints.length ? (next.z - point.z) / secondLength : firstX;
		const secondZ = index + 1 < waypoints.length ? (point.x - next.x) / secondLength : firstZ;
		const scale = offset / (1 + firstX * secondX + firstZ * secondZ);

		return { x: point.x + (firstX + secondX) * scale, y: point.y, z: point.z + (firstZ + secondZ) * scale };
	});

const STATIONS = [64, 408, 760, 1090, 1440, 1800, 2160, 2525, 2840, 3200, 3610, 4016];
const BENDS = [
	[0, -78, -78, 22, 80, 45, -56, -78, -15, 76, 46, 30],
	[45, 56, -42, -72, -26, 72, 79, -26, -71, -60, 22, 54],
	[-52, 38, 76, 9, -60, -60, 10, 77, 67, 5, -64, -12],
	[36, -28, -70, -70, 38, 79, -7, -77, -39, 39, 61, 10]
];
const ROAD_ELEVATION = 20;
const DECKS = [0, 0, 0, 0.5, 1.5, 1.5, 0, 0, 1, 1, 0, 0];

const ROADS = SECTOR_NAMES.map((_, index) => {
	const centerZ = -(index + 0.5) * (BATTLEFIELD_DEPTH / SECTOR_NAMES.length);
	const bends = BENDS[index % BENDS.length];
	const direction = index < BENDS.length ? 1 : -1;

	return STATIONS.map((x, station) => ({
		x,
		y: ROAD_ELEVATION + DECKS[station] * (0.8 + index * 0.06),
		z: centerZ - direction * bends[station]
	}));
});

const PATHS = ROADS.flatMap((road) => Array.from({ length: LANES_PER_ROAD }, (_, lane) => {
	const offset = (lane - (LANES_PER_ROAD - 1) / 2) * LANE_SPACING;
	return definePath(offsetRoad(road, offset));
}));

export const PATH_COUNT = PATHS.length;
export const CAMPAIGN_LANES = 14;
export const AVERAGE_PATH_LENGTH = PATHS.reduce((sum, path) => sum + path.length, 0) / PATH_COUNT;

const campaignRoad = getCampaignRoad();
const campaignPaths = Array.from({ length: CAMPAIGN_LANES }, (_, lane) => {
	const offset = (lane - (CAMPAIGN_LANES - 1) / 2) * LANE_SPACING;
	return definePath(offsetRoad(campaignRoad, offset));
});

export const getRoad = (sector: number): readonly PathWaypoint[] => ROADS[sector];
export const getPath = (pathId: number): EnemyPath =>
	pathId < PATH_COUNT ? PATHS[pathId] : campaignPaths[pathId - PATH_COUNT];

export const getPathLength = (pathId: number): number => getPath(pathId)?.waypoints.length ?? 0;
