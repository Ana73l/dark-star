import { from, prefab, read } from '@dark-star/ecs';
import type { EntityId, World } from '@dark-star/ecs';
import { Mesh, Tint } from '@dark-star/graphics';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { Damage } from '../combat/damage.component';
import { FireCooldown } from '../combat/fire-cooldown.component';
import { FireRate } from '../combat/fire-rate.component';
import { Range } from '../combat/range.component';
import { Target } from '../combat/target.component';
import { Turret } from '../combat/turret.component';
import { BattlefieldMeshes } from '../scene/battlefield-meshes.singleton';
import { rotationFromAngles } from '../transforms/rotation';

import { ChildOf } from './child-of.relationship';
import { TowerBase } from './tower-base.tag';
import { TowerLevel } from './tower-level.component';
import { TOWER_LEVELS } from './tower-levels';

export const TURRET_HEIGHT = 5.2;
export const MUZZLE_LENGTH = 6.7;

const Base = prefab()
	.with(TowerBase)
	.with(Position3)
	.with(Mesh);

const stats = TOWER_LEVELS[0];
const Tower = prefab()
	.with(Position3)
	.with(Rotation3)
	.with(Mesh)
	.with(Tint, { r: 1, g: 1, b: 1, a: 1 })
	.with(Range, { value: stats.range })
	.with(Target)
	.with(FireRate, { shotsPerSecond: stats.shotsPerSecond })
	.with(FireCooldown)
	.with(Damage, { value: stats.damage })
	.with(Turret)
	.with(TowerLevel)
	.with(ChildOf.outgoing(), Base);

const towerFields = [Position3, Rotation3, Mesh, Turret, from(Base, Position3, Mesh)] as const;

/** Builds a foundation and a separately aimed turret attached to it. */
export const createTower = (
	world: World,
	x: number,
	y: number,
	z: number,
	yaw: number
): EntityId => {
	const { registry } = world;
	const meshes = read(BattlefieldMeshes).resolve(world);
	return registry.createEntity(Tower, towerFields, (position, rotation, mesh, turret, basePosition, baseMesh) => {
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
	});
};
