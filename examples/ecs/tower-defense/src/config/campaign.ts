import { ShadowQuality } from '@dark-star/render';

import { switchbackLanes } from '../enemy-ai/path-data';
import { createCampaignTerrainMesh } from '../scene/geometry';
import { BUILD_CELL_SIZE } from '../terrain/build-cells';
import {
	CAMPAIGN_AREA,
	getCampaignRoad,
	isCampaignBlocked
} from '../terrain/campaign-terrain';
import { DEFENSE_HEIGHT } from '../terrain/defense-terrain';
import { createIronwood } from '../terrain/ironwood';

import type { BattlefieldPreset, Wave } from './battlefield';
import { roster, type Creature } from './creatures';

const [opening, ...later] = roster;
const name = 'Ironwood';
const road = getCampaignRoad();
const gate = road[0];
const keep = road[road.length - 1];
const x = (CAMPAIGN_AREA.column + CAMPAIGN_AREA.columns / 2) * BUILD_CELL_SIZE;
const z = -(CAMPAIGN_AREA.row + CAMPAIGN_AREA.rows / 2) * BUILD_CELL_SIZE;
const BETWEEN_WAVES = 12;
const PREPARATION = 20;
const OPENING_LEVELS = [
	{ count: 30, rate: 2.1, health: 24, speed: 16 },
	{ count: 54, rate: 3, health: 28, speed: 17 },
	{ count: 80, rate: 4, health: 36, speed: 19 },
	{ count: 108, rate: 5, health: 46, speed: 21 },
	{ count: 138, rate: 6.1, health: 58, speed: 22 }
];
const WAVE_GROWTH = { count: 4, rate: 0.16, health: 12, speed: 0.4 };

/**
 * After the opening waves, increase health and formation size together so
 * the damage needed per wave grows with the gold available for upgrades.
 * A faster release rate keeps the time to deploy each formation near 24 seconds.
 */
const wave = (creature: Creature, index: number): Wave => {
	const last = OPENING_LEVELS[OPENING_LEVELS.length - 1];
	const steps = index - OPENING_LEVELS.length + 1;
	const settings = OPENING_LEVELS[index] ?? {
		count: last.count + steps * WAVE_GROWTH.count,
		rate: last.rate + steps * WAVE_GROWTH.rate,
		health: last.health + steps * WAVE_GROWTH.health,
		speed: last.speed + steps * WAVE_GROWTH.speed
	};

	return {
		...settings,
		creatures: [creature],
		...switchbackLanes,
		delay: index === 0 ? PREPARATION : BETWEEN_WAVES,
		reward: 9
	};
};

export const campaign: BattlefieldPreset = {
	name,
	objective: 'Assault underway',
	startingGold: 525,
	baseHealth: 16,
	loseOnBreach: true,
	initialEnemies: 0,
	towers: [],
	pads: [],
	terrain: createCampaignTerrainMesh,
	scenery: createIronwood,
	shadows: { ...ShadowQuality.Medium, distance: 1350, mapSize: 2048 },
	buildArea: { ...CAMPAIGN_AREA, blocked: isCampaignBlocked },
	camera: {
		sectors: [
			{ name, x: x + 24, z, zoom: 720, yaw: 0, pitch: 1.1 },
			{ name: 'West gate', x: gate.x + 13, z: gate.z, zoom: 125, yaw: 0.92, pitch: 0.42 },
			{ name: 'Stronghold', x: keep.x + 34, z: keep.z, zoom: 270, yaw: -0.92, pitch: 0.68 }
		],
		initialSector: 0,
		overview: { x, z, zoom: 860 },
		overviewThreshold: 760,
		groundHeight: DEFENSE_HEIGHT
	},
	waves: [wave(opening, 0), ...later.map((creature, index) => wave(creature, index + 1))]
};
