import { archetype, relationship, tag } from '@dark-star/ecs';
import type { EntityId, World } from '@dark-star/ecs';

import { Damage, FireCooldown, FireRate, Range, Target, Turret } from '../combat/components';
import { Material, Mesh, MeshAsset } from '../renderer/components';
import { Position, Rotation } from '../transforms/components';

import { TOWER_LEVELS, TowerLevel } from './tower-levels';

export const TowerBase = tag();
export const ChildOf = relationship();
export const TURRET_HEIGHT = 5.2;
export const MUZZLE_LENGTH = 6.7;

const BaseShape = archetype(TowerBase, Position, Mesh, Material);
const TurretShape = archetype(Position, Rotation, Mesh, Material, Range, Target, FireRate, FireCooldown, Damage, Turret, TowerLevel);

/** Builds a foundation and a separately aimed turret attached to it. */
export const createTower = (registry: World['registry'], x: number, y: number, z: number, yaw: number): EntityId => {
	const base = registry.createEntity(BaseShape, (position, mesh, material) => {
		position.x = x;
		position.y = y;
		position.z = z;
		mesh.asset = MeshAsset.TowerBase;
		material.red = material.green = material.blue = 1;
	});
	return registry.createEntity([...TurretShape.components, ChildOf(base)], (
		position, rotation, mesh, material, range, target, rate, cooldown, damage, turret, level
	) => {
		const stats = TOWER_LEVELS[0];
		position.x = x;
		position.y = y;
		position.z = z + TURRET_HEIGHT;
		rotation.radians = turret.yaw = turret.homeYaw = yaw;
		rotation.pitch = turret.pitch = 0;
		mesh.asset = MeshAsset.Turret;
		material.red = material.green = material.blue = 1;
		range.value = stats.range;
		target.entity = 0n;
		rate.shotsPerSecond = stats.shotsPerSecond;
		cooldown.remaining = 0;
		damage.value = stats.damage;
		turret.travel = 0;
		level.rank = 0;
	});
};
