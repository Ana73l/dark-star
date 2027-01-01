import { assert } from '@dark-star/ecs';
import { ShadowQuality } from '@dark-star/render';

import {
	BATTLEFIELD_DEPTH,
	BATTLEFIELD_WIDTH,
	offsetRoad,
	ROAD_HALF_WIDTH,
	STRESS_ROADS,
	STRONGHOLD,
	sectorLanes
} from '../enemy-ai/path-data';
import { createStressTerrainMesh } from '../scene/geometry';
import { MEADOW_HEIGHT } from '../terrain/defense-terrain';
import { createStressScenery } from '../terrain/stress-scenery';

import type { BattlefieldPreset, BuildSite, CameraLayout, TowerSite } from './battlefield';
import { Creature } from './creatures';

export const MAX_ENEMIES = 200_000;
const SPEED = 10;
const SITES_PER_BANK = 44;
const BATTERY_SPACING = 11;
const CANNON_SLOTS = [4, 10];
const SITE_OFFSET = ROAD_HALF_WIDTH + 11;

/**
 * Space defenses by distance along each bank. The outside of a hairpin is
 * much longer than the inside, so a fixed count per bend crowds the inner pads.
 */
const placeDefenses = () => {
	const towers: TowerSite[] = [];
	const pads: BuildSite[] = [];

	for (const { waypoints } of STRESS_ROADS) {
		for (const side of [-1, 1]) {
			const bank = offsetRoad(waypoints, side * SITE_OFFSET);
			const distances = [0];
			for (let index = 1; index < bank.length; index++) {
				const a = bank[index - 1];
				const b = bank[index];
				distances.push(distances[index - 1] + Math.hypot(b.x - a.x, b.z - a.z));
			}

			const spacing = distances[distances.length - 1] / SITES_PER_BANK;
			let segment = 1;
			for (let slot = 0; slot < SITES_PER_BANK; slot++) {
				const distance = (slot + 0.5) * spacing;
				while (distance > distances[segment]) {
					segment++;
				}

				const a = bank[segment - 1];
				const b = bank[segment];
				const start = distances[segment - 1];
				const fraction = (distance - start) / (distances[segment] - start);
				const x = a.x + (b.x - a.x) * fraction;
				const z = a.z + (b.z - a.z) * fraction;
				const battery = slot % BATTERY_SPACING;
				if (CANNON_SLOTS.includes(battery)) {
					const yaw = Math.atan2(side * (a.z - b.z), side * (b.x - a.x));
					towers.push({ x, z, yaw });
				} else {
					pads.push({ x, z });
				}
			}
		}
	}
	return { towers, pads };
};

const sectors = STRESS_ROADS.map(({ name, waypoints: road }) => {
	const from = road[4];
	const to = road[5];

	return {
		name,
		x: (from.x + to.x) / 2,
		z: (from.z + to.z) / 2,
		zoom: 235,
		yaw: Math.atan2(from.z - to.z, to.x - from.x) + 0.24,
		pitch: 1.03
	};
});

const northwestPass = STRESS_ROADS[0].waypoints;
const [portal] = northwestPass;
const roadside = offsetRoad(northwestPass, ROAD_HALF_WIDTH - 12);
const southGate = {
	name: 'South gate',
	x: STRONGHOLD.x + STRONGHOLD.halfWidth / 2,
	z: STRONGHOLD.z + STRONGHOLD.halfWidth + 34,
	zoom: 270,
	yaw: 0,
	pitch: Math.PI * 0.3
};
const camera: CameraLayout = {
	sectors: [
		southGate,
		{ name: 'Stronghold', x: STRONGHOLD.x, z: STRONGHOLD.z, zoom: 940, yaw: 0.21, pitch: 1.04 },
		...sectors,
		{ name: 'Northwest gate', x: portal.x + 16, z: portal.z, zoom: 250, yaw: 1.12, pitch: 0.62 },
		{ name: 'Roadside', x: roadside[0].x + 245, z: roadside[0].z, zoom: 26, yaw: 1.3, pitch: 0.38 }
	],
	initialSector: 0,
	minZoom: 12,
	maxZoom: 6700,
	bounds: { minX: 0, maxX: BATTLEFIELD_WIDTH, minZ: -BATTLEFIELD_DEPTH, maxZ: 0 },
	orbit: true,
	edgeScroll: true,
	overview: {
		x: STRONGHOLD.x,
		z: STRONGHOLD.z,
		zoom: 6550,
		threshold: 1400,
		focus: { yaw: Math.PI / 2 - 1.34, pitch: 0.96, zoom: 188 }
	},
	groundHeight: MEADOW_HEIGHT
};

/** Replenish the initial formation at the rate enemies would finish an undefended road. */
export const stressTest = (population = MAX_ENEMIES): BattlefieldPreset => {
	assert(
		Number.isInteger(population) && population >= 1 && population <= MAX_ENEMIES,
		'Choose 1 to 200,000 enemies'
	);

	return {
		name: 'Stress test',
		objective: 'Defend the stronghold',
		routes: STRESS_ROADS.map(road => road.waypoints),
		startingGold: 1200,
		baseHealth: 200_000,
		loseOnBreach: false,
		initialEnemies: population,
		...placeDefenses(),
		terrain: createStressTerrainMesh,
		scenery: createStressScenery,
		shadows: { ...ShadowQuality.Disabled, distance: 620, mapSize: 2048 },
		camera,
		waves: [{
			creatures: [
				Creature.GreenBlob, Creature.Orc, Creature.Demon, Creature.GreenBlob,
				Creature.GolelingEvolved, Creature.Orc, Creature.GreenBlob, Creature.DragonEvolved,
				Creature.GreenBlob, Creature.Demon, Creature.Orc
			],
			delay: 0,
			count: Infinity,
			rate: (population * SPEED) / sectorLanes.averageLength,
			firstPath: sectorLanes.firstPath,
			lanes: sectorLanes.lanes,
			health: 24,
			speed: SPEED,
			reward: 2
		}]
	};
};
