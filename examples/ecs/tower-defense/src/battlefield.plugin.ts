import { archetype, read, World } from '@dark-star/ecs';
import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { BuildPad } from './building/build-pad.tag';
import { createTower } from './building/tower';
import { BaseHealth } from './core/base-health.component';
import { MatchPhase, MatchState } from './core/match-state.component';
import { Time } from './core/time.component';
import { Gold } from './economy/gold.component';
import { WaveConfig } from './enemy-ai/wave-config.component';
import { ENEMY_HEALTH, EnemyShape } from './enemy-ai/enemy';
import { FIRST_WAVE_DELAY } from './enemy-ai/waves';
import {
	AVERAGE_PATH_LENGTH,
	ENEMY_SPEED,
	getPath,
	getRoad,
	offsetRoad,
	PATH_COUNT,
	ROAD_HALF_WIDTH,
	SECTOR_NAMES
} from './enemy-ai/path-data';
import { Material } from './renderer/material.component';
import { Mesh, MeshAsset } from './renderer/mesh.component';
import { DEFENSE_HEIGHT } from './terrain/defense-terrain';
import { Position } from './transforms/position.component';

export const INITIAL_ENEMY_COUNT = 200_000;
const FORMATION_SIZE = 16;
const FORMATION_GAP = 2;

const BuildPadShape = archetype(BuildPad, Position, Mesh, Material);

/**
 * Sets a spawn rate for the population and the average time an enemy spends on the map.
 *
 * @param enemyCount - Number of enemies to place at startup.
 * @returns Initial values for the wave controller.
 */
export const createWaveConfig = (enemyCount = 0) => ({
	waveId: enemyCount > 0 ? 1 : 0,
	remaining: 0,
	countdown: enemyCount > 0 ? 0 : FIRST_WAVE_DELAY,
	initialEnemies: enemyCount,
	nextPath: 0,
	spawnRate: (enemyCount * ENEMY_SPEED) / AVERAGE_PATH_LENGTH,
	spawnAccumulator: 0
});

/**
 * Places defense towers and empty build pads on the flanks of each road.
 *
 * @param world - Main world that owns the battlefield entities.
 */
const populateDefenses = (world: World): void => {
	const { registry } = world;
	for (let sector = 0; sector < SECTOR_NAMES.length; sector++) {
		for (const side of [-1, 1]) {
			const flank = offsetRoad(getRoad(sector), side * (ROAD_HALF_WIDTH + 11));
			for (let index = 1; index < flank.length; index++) {
				const from = flank[index - 1];
				const to = flank[index];
				for (let slot = 0; slot < 4; slot++) {
					const fraction = (slot + 0.5) / 4;
					const x = from.x + (to.x - from.x) * fraction;
					const y = from.y + (to.y - from.y) * fraction;
					if (slot === 2 && (side === 1 || index % 2 === 0)) {
						createTower(registry, x, y, DEFENSE_HEIGHT, (-side * Math.PI) / 2);
					} else {
						registry.createEntity(BuildPadShape, (position, mesh, material) => {
							position.x = x;
							position.y = y;
							position.z = DEFENSE_HEIGHT;
							mesh.asset = MeshAsset.Pad;
							material.red = material.green = material.blue = 1;
						});
					}
				}
			}
		}
	}
};

/**
 * Places towers and spreads the initial wave along the battlefield routes.
 *
 * @param world - Main world that owns the initial entity population.
 * @param enemyCount - Number of enemies distributed across the roads.
 */
const populateBattlefield = (world: World, enemyCount: number): void => {
	if (enemyCount === 0) {
		return;
	}

	populateDefenses(world);

	// Stagger neighboring lanes and leave extra space between groups of vehicles.
	world.registry.createEntity(
		enemyCount,
		EnemyShape,
		(position, rotation, movement, velocity, speed, health, armor, reward, path, progress, waypoint, mesh, material, index) => {
			const lane = index % PATH_COUNT;
			const { waypoints, distances, length } = getPath(lane);
			const laneCount = Math.ceil((enemyCount - lane) / PATH_COUNT);
			const row = Math.floor(index / PATH_COUNT);
			const slotCount = laneCount + Math.floor((laneCount - 1) / FORMATION_SIZE) * FORMATION_GAP;
			const stagger = 0.2 + ((lane * 17) % 37) / 60;
			const slot = row + Math.floor(row / FORMATION_SIZE) * FORMATION_GAP + stagger;
			const distance = slot * length / slotCount;
			let segmentIndex = 0;
			while (distance >= distances[segmentIndex + 1]) {
				segmentIndex++;
			}

			const from = waypoints[segmentIndex];
			const to = waypoints[segmentIndex + 1];
			const start = distances[segmentIndex];
			const fraction = (distance - start) / (distances[segmentIndex + 1] - start);
			position.x = movement.x = from.x + (to.x - from.x) * fraction;
			position.y = movement.y = from.y + (to.y - from.y) * fraction;
			position.z = movement.z = from.z + (to.z - from.z) * fraction;
			rotation.radians = to.yaw;
			rotation.pitch = to.pitch;
			velocity.x = velocity.y = velocity.z = 0;
			speed.value = ENEMY_SPEED;
			health.current = health.max = ENEMY_HEALTH;
			armor.value = 0;
			reward.value = 2;
			path.value = lane;
			progress.value = segmentIndex / (waypoints.length - 1);
			waypoint.value = segmentIndex + 1;
			mesh.asset = MeshAsset.Enemy;
			material.red = material.green = material.blue = 1;
		}
	);

};

/**
 * Sets the initial match values and populates the battlefield on main.
 *
 * @param worldBuilder - Builder that receives the initial match values and startup callback.
 */
export const BattlefieldPlugin = (worldBuilder: WorldBuilder<WorldContext>): void => {
	worldBuilder
		.registerComponent(Time, { deltaSeconds: 1 / 64 })
		.registerComponent(BaseHealth, { current: 16, max: 16 })
		.registerComponent(Gold, { value: 525 })
		.registerComponent(MatchState, { phase: MatchPhase.Preparation, paused: 0 })
		.registerComponent(WaveConfig, createWaveConfig())
		.onStartup([World, read(WaveConfig)], (world, wave) => populateBattlefield(world, wave.initialEnemies));
};
