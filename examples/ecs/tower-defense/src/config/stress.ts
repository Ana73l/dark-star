import { assert } from '@dark-star/ecs';

import {
	BATTLEFIELD_DEPTH,
	BATTLEFIELD_WIDTH,
	getRoad,
	offsetRoad,
	ROAD_HALF_WIDTH,
	SECTOR_NAMES,
	sectorLanes
} from '../enemy-ai/path-data';
import { createStressTerrainMesh } from '../scene/geometry';

import type { BattlefieldPreset, BuildSite, CameraLayout, TowerSite } from './battlefield';
import { Creature } from './creatures';

export const MAX_ENEMIES = 200_000;
const SPEED = 10;
const SITES_PER_SEGMENT = 4;

/** Alternate batteries and empty pads along both sides of each road. */
const placeDefenses = () => {
	const towers: TowerSite[] = [];
	const pads: BuildSite[] = [];

	for (let sector = 0; sector < SECTOR_NAMES.length; sector++) {
		for (const side of [-1, 1]) {
			const flank = offsetRoad(getRoad(sector), side * (ROAD_HALF_WIDTH + 11));
			for (let index = 1; index < flank.length; index++) {
				const from = flank[index - 1];
				const to = flank[index];
				for (let slot = 0; slot < SITES_PER_SEGMENT; slot++) {
					const fraction = (slot + 0.5) / SITES_PER_SEGMENT;
					const x = from.x + (to.x - from.x) * fraction;
					const z = from.z + (to.z - from.z) * fraction;
					if (slot === 2 && (side === 1 || index % 2 === 0)) {
						towers.push({ x, z, yaw: side === 1 ? 0 : Math.PI });
					} else {
						pads.push({ x, z });
					}
				}
			}
		}
	}
	return { towers, pads };
};

const INITIAL_SECTOR = 3;
const sectors = SECTOR_NAMES.map((name, sector) => {
	const flank = offsetRoad(getRoad(sector), 12 - ROAD_HALF_WIDTH);
	const from = flank[3];
	const to = flank[4];

	return {
		name,
		x: from.x + (to.x - from.x) * 0.23,
		z: from.z + (to.z - from.z) * 0.23,
		zoom: 188,
		yaw: Math.PI / 2 - 1.34,
		pitch: 0.96
	};
});

const camera: CameraLayout = {
	sectors: [
		...sectors,
		{ ...sectors[INITIAL_SECTOR], name: 'Roadside', zoom: 26, yaw: 1.3, pitch: 0.38 }
	],
	initialSector: INITIAL_SECTOR,
	overview: { x: BATTLEFIELD_WIDTH / 2, z: -BATTLEFIELD_DEPTH / 2, zoom: 4000 },
	overviewThreshold: 1400,
	groundHeight: 0
};

/** Replenish the initial formation at the rate enemies would finish an undefended road. */
export const stressTest = (population = MAX_ENEMIES): BattlefieldPreset => {
	assert(
		Number.isInteger(population) && population >= 1 && population <= MAX_ENEMIES,
		'Choose 1 to 200,000 enemies'
	);

	return {
		name: 'Stress test',
		objective: 'Battlefield stress test',
		startingGold: 1200,
		baseHealth: 200_000,
		loseOnBreach: false,
		initialEnemies: population,
		...placeDefenses(),
		terrain: createStressTerrainMesh,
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
