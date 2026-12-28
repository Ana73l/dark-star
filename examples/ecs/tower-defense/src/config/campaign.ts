import { SECTOR_NAMES, switchbackLanes } from '../enemy-ai/path-data';
import { createCampaignTerrainMesh } from '../scene/geometry';
import { BUILD_CELL_SIZE } from '../terrain/build-cells';
import {
	CAMPAIGN_AREA,
	CAMPAIGN_SECTOR,
	getCampaignRoad,
	isCampaignRoadCell
} from '../terrain/campaign-terrain';
import { DEFENSE_HEIGHT } from '../terrain/defense-terrain';

import type { BattlefieldPreset, Wave } from './battlefield';
import { roster, type Creature } from './creatures';

const [opening, ...later] = roster;
const name = SECTOR_NAMES[CAMPAIGN_SECTOR];
const [gate] = getCampaignRoad();
const x = (CAMPAIGN_AREA.column + CAMPAIGN_AREA.columns / 2) * BUILD_CELL_SIZE;
const z = -(CAMPAIGN_AREA.row + CAMPAIGN_AREA.rows / 2) * BUILD_CELL_SIZE;
const BETWEEN_WAVES = 12;
const PREPARATION = 20;
const OPENING_LEVELS = [
	{ count: 30, rate: 2.6, lanes: 6, health: 24, speed: 16 },
	{ count: 54, rate: 3.8, lanes: 10, health: 28, speed: 17 },
	{ count: 80, rate: 5, lanes: 14, health: 36, speed: 19 },
	{ count: 108, rate: 6.3, lanes: 14, health: 46, speed: 21 },
	{ count: 138, rate: 7.6, lanes: 14, health: 58, speed: 22 }
];
const WAVE_GROWTH = { count: 4, rate: 0.2, health: 12, speed: 0.4 };

/**
 * After the opening waves, increase health and formation size together so
 * the damage needed per wave grows with the gold available for upgrades.
 * A faster release rate keeps the time to deploy each formation near 20 seconds.
 */
const wave = (creature: Creature, index: number): Wave => {
	const last = OPENING_LEVELS[OPENING_LEVELS.length - 1];
	const steps = index - OPENING_LEVELS.length + 1;
	const settings = OPENING_LEVELS[index] ?? {
		count: last.count + steps * WAVE_GROWTH.count,
		rate: last.rate + steps * WAVE_GROWTH.rate,
		lanes: last.lanes,
		health: last.health + steps * WAVE_GROWTH.health,
		speed: last.speed + steps * WAVE_GROWTH.speed
	};

	return {
		...settings,
		creatures: [creature],
		firstPath: switchbackLanes.firstPath + Math.floor((switchbackLanes.lanes - settings.lanes) / 2),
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
	buildArea: { ...CAMPAIGN_AREA, blocked: isCampaignRoadCell },
	camera: {
		sectors: [
			{ name, x, z, zoom: 650, yaw: 0, pitch: 1.24 },
			{ name: 'West gate', x: gate.x + 48, z: gate.z, zoom: 26, yaw: 1.18, pitch: 0.38 }
		],
		initialSector: 0,
		overview: { x, z, zoom: 860 },
		overviewThreshold: 760,
		groundHeight: DEFENSE_HEIGHT
	},
	waves: [wave(opening, 0), ...later.map((creature, index) => wave(creature, index + 1))]
};
