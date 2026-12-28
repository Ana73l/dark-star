import { read, type EntityId, type SpawnInitializer, type World } from '@dark-star/ecs';

import { rotationFromAngles } from '../math/rotation';
import { TowerPrefab, UpgradeableTowerPrefab, towerFields } from '../prefabs/tower.prefab';
import { BattlefieldMeshes } from '../scene/battlefield-meshes.singleton';

export const TURRET_HEIGHT = 5.2;
export const MUZZLE_LENGTH = 6.7;

/** Initialize the foundation and its separately aimed turret in the same spawn. */
const initializeTower = (
	world: World,
	x: number,
	y: number,
	z: number,
	yaw: number
): SpawnInitializer<typeof towerFields> => {
	const meshes = read(BattlefieldMeshes).resolve(world);

	return (position, rotation, mesh, turret, basePosition, baseMesh) => {
		basePosition.x = x;
		basePosition.y = y;
		basePosition.z = z;
		baseMesh.asset = meshes.towerBase;

		position.x = x;
		position.y = y + TURRET_HEIGHT;
		position.z = z;
		turret.currentYaw = turret.yaw = turret.homeYaw = yaw;
		rotationFromAngles(yaw, 0, rotation);
		mesh.asset = meshes.turret;
	};
};

export const createTower = (world: World, x: number, y: number, z: number, yaw: number): EntityId =>
	world.registry.createEntity(TowerPrefab, towerFields, initializeTower(world, x, y, z, yaw));

export const createUpgradeableTower = (
	world: World,
	x: number,
	y: number,
	z: number,
	yaw: number
): EntityId =>
	world.registry.createEntity(
		UpgradeableTowerPrefab,
		towerFields,
		initializeTower(world, x, y, z, yaw)
	);
