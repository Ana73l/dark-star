import { archetype, read } from '@dark-star/ecs';
import type { World } from '@dark-star/ecs';
import { ActiveCamera, CameraUp, Mesh, OrbitCamera3, PerspectiveCamera3, Tint } from '@dark-star/graphics';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { BuildPad } from './building/build-pad.tag';
import { createTower } from './building/tower';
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
import { BattlefieldMeshes } from './scene/battlefield-meshes.singleton';
import { Camera } from './scene/camera';
import { CameraControls } from './scene/camera-controls.component';
import { PlacementCursor, PlacementGrid } from './scene/overlay.system';
import { CAMPAIGN_SECTOR } from './terrain/campaign-terrain';
import { DEFENSE_HEIGHT } from './terrain/defense-terrain';

export const INITIAL_ENEMY_COUNT = 200_000;
const FORMATION_SIZE = 16;
const FORMATION_GAP = 2;

const BuildPadShape = archetype(BuildPad, Position3, Mesh);
const TerrainShape = archetype(Position3, Mesh);
const CameraShape = archetype(ActiveCamera, CameraControls, OrbitCamera3, PerspectiveCamera3, Position3, Rotation3);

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
	nextPath: 0,
	spawnRate: (enemyCount * ENEMY_SPEED) / AVERAGE_PATH_LENGTH,
	spawnAccumulator: 0
});

/**
 * Places the terrain and focuses the camera for the selected match mode.
 *
 * @param world - Main world that owns the scene entities.
 * @param stress - Whether to use the stress battlefield scale.
 */
export const populateTerrainAndCamera = (world: World, stress: boolean): void => {
	const meshes = read(BattlefieldMeshes).resolve(world);
	world.registry.createEntity(TerrainShape, (position, mesh) => {
		position.x = position.y = position.z = 0;
		mesh.asset = meshes.terrain;
	});
	world.registry.createEntity(CameraShape, (controls, orbit, perspective, _position, rotation) => {
		orbit.upAxis = CameraUp.Y;
		rotation.w = 1;
		perspective.far = 16_000;
		perspective.near = 1;
		perspective.fovY = 2 * Math.PI / 7;
		new Camera(orbit, controls).focusSector(CAMPAIGN_SECTOR, stress);
	});
	if (!stress) {
		world.registry.createEntity([PlacementGrid, Position3, Mesh]);
		world.registry.createEntity([PlacementCursor, Position3, Mesh, Tint]);
	}
};

/**
 * Places defense towers and empty build pads on the flanks of each road.
 *
 * @param world - Main world that owns the battlefield entities.
 */
const populateDefenses = (world: World): void => {
	const { registry } = world;
	const meshes = read(BattlefieldMeshes).resolve(world);
	for (let sector = 0; sector < SECTOR_NAMES.length; sector++) {
		for (const side of [-1, 1]) {
			const flank = offsetRoad(getRoad(sector), side * (ROAD_HALF_WIDTH + 11));
			for (let index = 1; index < flank.length; index++) {
				const from = flank[index - 1];
				const to = flank[index];
				for (let slot = 0; slot < 4; slot++) {
					const fraction = (slot + 0.5) / 4;
					const x = from.x + (to.x - from.x) * fraction;
					const z = from.z + (to.z - from.z) * fraction;
					if (slot === 2 && (side === 1 || index % 2 === 0)) {
						createTower(world, x, DEFENSE_HEIGHT, z, side === 1 ? 0 : Math.PI);
					} else {
						registry.createEntity(BuildPadShape, (position, mesh) => {
							position.x = x;
							position.y = DEFENSE_HEIGHT;
							position.z = z;
							mesh.asset = meshes.pad;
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
export const populateBattlefield = (world: World, enemyCount: number): void => {
	if (enemyCount === 0) {
		return;
	}

	populateDefenses(world);
	const meshes = read(BattlefieldMeshes).resolve(world);

	// Stagger neighboring lanes and leave extra space between groups of vehicles.
	world.registry.createEntity(
		enemyCount,
		EnemyShape,
		(position, rotation, velocity, speed, health, armor, reward, path, progress, waypoint, mesh, index) => {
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
			position.x = from.x + (to.x - from.x) * fraction;
			position.y = from.y + (to.y - from.y) * fraction;
			position.z = from.z + (to.z - from.z) * fraction;
			rotation.x = to.rotation.x;
			rotation.y = to.rotation.y;
			rotation.z = to.rotation.z;
			rotation.w = to.rotation.w;
			velocity.x = velocity.y = velocity.z = 0;
			speed.value = ENEMY_SPEED;
			health.current = health.max = ENEMY_HEALTH;
			armor.value = 0;
			reward.value = 2;
			path.value = lane;
			progress.value = segmentIndex / (waypoints.length - 1);
			waypoint.value = segmentIndex + 1;
			mesh.asset = meshes.enemy;
		}
	);
};
