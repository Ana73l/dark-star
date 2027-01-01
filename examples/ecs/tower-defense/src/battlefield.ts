import { World, read, system, type ComponentData } from '@dark-star/ecs';

import { createTower } from './building/tower';
import type { BattlefieldPreset, Wave } from './config/battlefield';
import { Battlefield } from './config/battlefield.resource';
import { getPath } from './enemy-ai/path-data';
import { BuildPadPrefab, padFields } from './prefabs/build-pad.prefab';
import { CameraPrefab, cameraFields } from './prefabs/camera.prefab';
import { BossPrefab, EnemyPrefab, enemyFields, setEnemyModel, type InitializeEnemy } from './prefabs/enemy.prefab';
import { DaylightPrefab, SunPrefab } from './prefabs/lighting.prefab';
import { PlacementCursorPrefab, PlacementGridPrefab } from './prefabs/placement.prefab';
import { TerrainPrefab, terrainFields } from './prefabs/terrain.prefab';
import { loadBattlefieldMeshes } from './scene/battlefield-assets';
import { BattlefieldMeshes } from './scene/battlefield-meshes.singleton';
import { focusSector } from './scene/camera';
import { CreatureModels, type CreatureModel } from './scene/creature-models.resource';
import { DEFENSE_HEIGHT } from './terrain/defense-terrain';

type MeshIds = Readonly<ComponentData<typeof BattlefieldMeshes>>;

const FORMATION_SIZE = 16;
const FORMATION_GAP = 2;

/** Create the camera and placement overlays that belong to this battlefield. */
const populateTerrainAndCamera = (
	world: World,
	preset: BattlefieldPreset,
	meshes: MeshIds
): void => {
	const { camera } = preset;

	world.registry.createEntity(DaylightPrefab);
	world.registry.createEntity(SunPrefab);
	world.registry.createEntity(TerrainPrefab, terrainFields, (mesh) => {
		mesh.asset = meshes.terrain;
	});
	world.registry.createEntity(CameraPrefab, cameraFields, (controls, orbit) => {
		controls.overviewThreshold = camera.overview?.threshold ?? Infinity;
		focusSector(orbit, controls, camera, camera.initialSector);
	});

	if (preset.buildArea) {
		world.registry.createEntity(PlacementGridPrefab);
		world.registry.createEntity(PlacementCursorPrefab);
	}
};

/** Fixed towers are ready to fire on the first tick. Players can buy the remaining sites. */
const populateDefenses = (
	world: World,
	{ towers, pads }: BattlefieldPreset,
	meshes: MeshIds
): void => {
	for (const { x, z, yaw } of towers) {
		createTower(world, x, DEFENSE_HEIGHT, z, yaw);
	}

	if (pads.length > 0) {
		world.registry.createEntity(
			pads.length,
			BuildPadPrefab,
			padFields,
			(position, mesh, index) => {
				position.x = pads[index].x;
				position.y = DEFENSE_HEIGHT;
				position.z = pads[index].z;
				mesh.asset = meshes.pad;
			}
		);
	}
};

/** Distribute the opening formation along the same paths used by later reinforcements. */
const populateFormation = (
	world: World,
	enemyCount: number,
	wave: Wave,
	models: readonly CreatureModel[]
): void => {
	// Stagger neighboring lanes and leave extra space between groups of creatures.
	const initialize: InitializeEnemy = (
		position, rotation, speed, health, reward, path, progress, waypoint, mesh, animation, index
	) => {
		const offset = index % wave.lanes;
		const lane = wave.firstPath + offset;
		const { waypoints, distances, length } = getPath(lane);
		const laneCount = Math.ceil((enemyCount - offset) / wave.lanes);
		const row = Math.floor(index / wave.lanes);
		const slotCount =
			laneCount + Math.floor((laneCount - 1) / FORMATION_SIZE) * FORMATION_GAP;
		const stagger = 0.2 + ((lane * 17) % 37) / 60;
		const slot = row + Math.floor(row / FORMATION_SIZE) * FORMATION_GAP + stagger;
		const distance = (slot * length) / slotCount;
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
		speed.value = wave.speed;
		health.current = health.max = wave.health;
		reward.value = wave.reward;
		path.value = lane;
		progress.value = segmentIndex / (waypoints.length - 1);
		waypoint.value = segmentIndex + 1;
		setEnemyModel(mesh, animation, models, wave, index);
	};

	if (wave.boss) {
		world.registry.createEntity(enemyCount, BossPrefab, enemyFields, initialize);
	} else {
		world.registry.createEntity(enemyCount, EnemyPrefab, enemyFields, initialize);
	}
};

/** Seed the map once, after its world-local models have loaded. */
export const seedBattlefield = system(
	[World, read(Battlefield), read(BattlefieldMeshes), read(CreatureModels)],
	(world, preset, meshes, models) => {
		populateTerrainAndCamera(world, preset, meshes);
		populateDefenses(world, preset, meshes);
		if (preset.initialEnemies > 0) {
			populateFormation(world, preset.initialEnemies, preset.waves[0], models);
		}
	}
)
	.after(loadBattlefieldMeshes);
