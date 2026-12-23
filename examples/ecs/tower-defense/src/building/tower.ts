import { archetype, read } from '@dark-star/ecs';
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

const BaseShape = archetype(TowerBase, Position3, Mesh);
const TurretShape = archetype(
	Position3,
	Rotation3,
	Mesh,
	Tint,
	Range,
	Target,
	FireRate,
	FireCooldown,
	Damage,
	Turret,
	TowerLevel
);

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
	const base = registry.createEntity(BaseShape, (position, mesh) => {
		position.x = x;
		position.y = y;
		position.z = z;
		mesh.asset = meshes.towerBase;
	});
	return registry.createEntity(
		[...TurretShape.components, ChildOf(base)],
		(
			position,
			rotation,
			mesh,
			tint,
			range,
			target,
			rate,
			cooldown,
			damage,
			turret,
			level
		) => {
			const stats = TOWER_LEVELS[0];
			position.x = x;
			position.y = y + TURRET_HEIGHT;
			position.z = z;
			turret.currentYaw = turret.yaw = turret.homeYaw = yaw;
			turret.currentPitch = turret.pitch = 0;
			rotationFromAngles(turret.currentYaw, turret.currentPitch, rotation);
			mesh.asset = meshes.turret;
			tint.r = tint.g = tint.b = tint.a = 1;
			range.value = stats.range;
			target.entity = 0n;
			rate.shotsPerSecond = stats.shotsPerSecond;
			cooldown.remaining = 0;
			damage.value = stats.damage;
			turret.travel = 0;
			level.rank = 0;
		}
	);
};
