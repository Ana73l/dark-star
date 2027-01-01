import { ShadowQuality } from '@dark-star/render';

import { bossLane, switchbackLanes } from '../enemy-ai/path-data';
import { createCampaignTerrainMesh } from '../scene/geometry';
import { BUILD_CELL_SIZE } from '../terrain/build-cells';
import {
	CAMPAIGN_AREA,
	TILE_SIZE,
	getCampaignGroves,
	getCampaignRoad,
	isCampaignBlocked
} from '../terrain/campaign-terrain';
import { DEFENSE_HEIGHT } from '../terrain/defense-terrain';
import { createIronwood } from '../terrain/ironwood';

import type { BattlefieldPreset, Wave } from './battlefield';
import { Creature, roster } from './creatures';

const BOSS_INTERVAL = 10;
const BOSS_HEALTH_SHARE = 0.75;
const KILL_REWARD = 9;
const bosses: readonly Creature[] = [
	Creature.SkullOrc,
	Creature.Yeti,
	Creature.SkullGhost,
	Creature.Demon,
	Creature.DragonEvolved
];

// Reserve the bosses first so each model still appears in exactly one wave.
const lineup = roster.filter(creature => !bosses.includes(creature));
for (const [index, boss] of bosses.entries()) {
	lineup.splice((index + 1) * BOSS_INTERVAL - 1, 0, boss);
}
const [opening, ...later] = lineup;

const name = 'Ironwood';
const road = getCampaignRoad();
const gate = road[0];
const keep = road[road.length - 1];
// Frame the entrance arch, every construction cell and the village beyond the bridge.
const bounds = {
	minX: gate.x - TILE_SIZE / 2,
	maxX: keep.x + 3 * TILE_SIZE,
	minZ: -(CAMPAIGN_AREA.row + CAMPAIGN_AREA.rows) * BUILD_CELL_SIZE,
	maxZ: -CAMPAIGN_AREA.row * BUILD_CELL_SIZE
};
const x = (bounds.minX + bounds.maxX) / 2;
const z = (bounds.minZ + bounds.maxZ) / 2;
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

	const formation: Wave = {
		...settings,
		creatures: [creature],
		...switchbackLanes,
		delay: index === 0 ? PREPARATION : BETWEEN_WAVES,
		reward: KILL_REWARD
	};
	if (!bosses.includes(creature)) {
		return formation;
	}

	// A single target spends less time under fire than a whole column of monsters.
	// Keep the full bounty so the next round of upgrades stays affordable.
	return {
		...formation,
		...bossLane,
		boss: true,
		count: 1,
		health: Math.round(settings.health * settings.count * BOSS_HEALTH_SHARE),
		reward: settings.count * KILL_REWARD
	};
};

export const campaign: BattlefieldPreset = {
	name,
	objective: 'Assault underway',
	routes: [road],
	groves: getCampaignGroves(),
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
		sectors: [{ name, x, z, yaw: 0, pitch: Math.PI * 0.3 }],
		initialSector: 0,
		groundHeight: DEFENSE_HEIGHT,
		minZoom: 12,
		bounds,
		orbit: false,
		edgeScroll: true
	},
	waves: [wave(opening, 0), ...later.map((creature, index) => wave(creature, index + 1))]
};
