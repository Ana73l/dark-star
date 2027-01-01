import type { ComponentData } from '@dark-star/ecs';
import type { Rotation3 } from '@dark-star/transforms3';

import { BOSS_SCALE } from '../config/creatures';
import { rotationFromAngles } from '../math/rotation';
import { getCampaignRoad } from '../terrain/campaign-terrain';

export type PathWaypoint = Readonly<{ x: number; y: number; z: number }>;

export const BATTLEFIELD_WIDTH = 4096;
export const BATTLEFIELD_DEPTH = 3072;
export const LANES_PER_ROAD = 36;
export const LANE_SPACING = 4;
export const ROAD_HALF_WIDTH = LANES_PER_ROAD * LANE_SPACING / 2 + 2;

export const STRONGHOLD = {
	x: BATTLEFIELD_WIDTH / 2,
	z: -BATTLEFIELD_DEPTH / 2,
	halfWidth: 300
} as const;

export const GATE_SETBACK = 8;

type EnemyPath = Readonly<{
	waypoints: readonly DirectedWaypoint[];
	distances: readonly number[];
	length: number;
}>;

// The heading at a waypoint describes the segment leading to it.
type DirectedWaypoint = PathWaypoint & {
	readonly rotation: Readonly<ComponentData<typeof Rotation3>>;
};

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

// Design one pair of approaches in distances from the keep. Mirroring the pair
// gives each corner the same travel times and each wall two separate gates.
const CORNERS = [
	{ name: 'Northwest', x: -1, z: -1 },
	{ name: 'Northeast', x: 1, z: -1 },
	{ name: 'Southeast', x: 1, z: 1 },
	{ name: 'Southwest', x: -1, z: 1 }
] as const;

const GATE_OFFSET = STRONGHOLD.halfWidth / 2;
const BREACH = STRONGHOLD.halfWidth + GATE_SETBACK;
const ROAD_ELEVATION = 20;
// Each station gives the offsets along X and Z, then the rise above the road deck.
const PASS = [
	[1650, 1380, 0], [1120, 1380, 0], [970, 1230, 0.5], [970, 740, 1.5],
	[830, 600, 1.5], [680, 600, 1], [540, 740, 0.5], [540, 1240, 0],
	[400, 1380, 1], [290, 1380, 1], [GATE_OFFSET, 1240, 0], [GATE_OFFSET, BREACH, 0]
] as const;
const RIDGE = [
	[1900, 1190, 0], [1900, 265, 0], [1790, 155, 0.5], [1680, 155, 1.5],
	[1570, 265, 1.5], [1570, 892, 1], [1460, 1002, 0.5], [1350, 1002, 0],
	[1240, 892, 1], [1240, 300, 1], [1090, GATE_OFFSET, 0], [BREACH, GATE_OFFSET, 0]
] as const;

/** The deck, defenses, scenery and enemy paths all follow these same centerlines. */
export const STRESS_ROADS = CORNERS.flatMap(corner => [PASS, RIDGE].map(route => ({
	name: corner.name + (route === PASS ? ' pass' : ' ridge'),
	waypoints: route.map(([x, z, rise]) => ({
		x: STRONGHOLD.x + corner.x * x,
		y: ROAD_ELEVATION + rise,
		z: STRONGHOLD.z + corner.z * z
	}))
})));

const defineLanes = (road: readonly PathWaypoint[], count: number, spacing = LANE_SPACING) =>
	Array.from({ length: count }, (_, lane) => {
		const offset = (lane - (count - 1) / 2) * spacing;
		return definePath(offsetRoad(road, offset));
	});

const sectorPaths = STRESS_ROADS.flatMap(road => defineLanes(road.waypoints, LANES_PER_ROAD));
// The outside lane stays inside the rounded corner of the ten-unit-wide road.
const switchbackPaths = defineLanes(getCampaignRoad(), 3, 3.25);

// The creature models have their origin 0.95 units above their feet. Raise the
// centerline once so a larger model stays on the deck even as the bridge rises.
const CREATURE_ORIGIN_HEIGHT = 0.95;
const bossPath = definePath(getCampaignRoad().map(point => ({
	...point,
	y: point.y + CREATURE_ORIGIN_HEIGHT * (BOSS_SCALE - 1)
})));

// Every thread constructs this table in the same order. Only the lane ID travels with an enemy.
const paths = [...sectorPaths, ...switchbackPaths, bossPath];

export const sectorLanes = {
	firstPath: 0,
	lanes: sectorPaths.length,
	averageLength: sectorPaths.reduce((sum, path) => sum + path.length, 0) / sectorPaths.length
} as const;

export const switchbackLanes = {
	firstPath: sectorPaths.length,
	lanes: switchbackPaths.length
} as const;

export const bossLane = {
	firstPath: paths.length - 1,
	lanes: 1
} as const;

export const getPath = (pathId: number): EnemyPath => paths[pathId];
