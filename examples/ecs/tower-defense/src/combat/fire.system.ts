import { EntityCommands, NIL_ID, archetype, query, read, write } from '@dark-star/ecs';

import { MUZZLE_LENGTH } from '../building/tower';
import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { Time } from '../core/time.component';
import { Movement } from '../movement/movement.component';
import { Lifetime } from '../projectiles/lifetime.component';
import { Projectile } from '../projectiles/projectile.tag';
import { Material } from '../renderer/material.component';
import { Mesh, MeshAsset } from '../renderer/mesh.component';
import { Position } from '../transforms/position.component';
import { Rotation } from '../transforms/rotation.component';
import { Velocity } from '../transforms/velocity.component';

import { aimTurrets, PROJECTILE_SPEED } from './aim.system';
import { Damage } from './damage.component';
import { FireCooldown } from './fire-cooldown.component';
import { FireRate } from './fire-rate.component';
import { Target } from './target.component';
import { Turret } from './turret.component';

const ProjectileShape = archetype(Projectile, Position, Velocity, Movement, Damage, Lifetime, Mesh, Material);
const angleDifference = (desired: number, current: number): number =>
	Math.atan2(Math.sin(desired - current), Math.cos(desired - current));

export const rotateTurrets = query().with(Turret, Rotation)
	.select(read(Turret), write(Rotation))
	.system([read(Time), read(MatchState)], (turrets, time, match) => {
		if (!simulating(match)) {
			return;
		}
		const limit = 2.8 * time.deltaSeconds;
		for (const [count, aim, rotation] of turrets) {
			for (let row = 0; row < count; row++) {
				const turn = angleDifference(aim.yaw[row], rotation.radians[row]);
				rotation.radians[row] += Math.max(-limit, Math.min(limit, turn));
				const pitch = aim.pitch[row] - rotation.pitch[row];
				rotation.pitch[row] += Math.max(-limit, Math.min(limit, pitch));
			}
		}
	}).after(aimTurrets);

export const fire = query().with(Turret, Position, Rotation, Target, FireRate, FireCooldown, Damage)
	.select(read(Position), read(Rotation), read(Target), read(FireRate), write(FireCooldown), read(Damage), read(Turret))
	.system([EntityCommands, read(Time), read(MatchState)], (towers, commands, time, match) => {
		if (!simulating(match)) {
			return;
		}
		for (const [count, positions, rotation, targets, rates, cooldown, damages, aim] of towers) {
			for (let row = 0; row < count; row++) {
				const left = Math.max(0, cooldown.remaining[row] - time.deltaSeconds);
				cooldown.remaining[row] = left;
				const yaw = rotation.radians[row];
				const pitch = rotation.pitch[row];
				if (left > 0 || targets.entity[row] === NIL_ID ||
					Math.abs(angleDifference(aim.yaw[row], yaw)) > 0.008 || Math.abs(aim.pitch[row] - pitch) > 0.008) {
					continue;
				}
				const horizontal = Math.cos(pitch);
				const dx = Math.cos(yaw) * horizontal;
				const dy = Math.sin(yaw) * horizontal;
				const dz = Math.sin(pitch);
				commands.spawn(ProjectileShape, (position, velocity, movement, damage, lifetime, mesh, material) => {
					position.x = movement.x = positions.x[row] + dx * MUZZLE_LENGTH;
					position.y = movement.y = positions.y[row] + dy * MUZZLE_LENGTH;
					position.z = movement.z = positions.z[row] + dz * MUZZLE_LENGTH;
					velocity.x = dx * PROJECTILE_SPEED;
					velocity.y = dy * PROJECTILE_SPEED;
					velocity.z = dz * PROJECTILE_SPEED;
					damage.value = damages.value[row];
					lifetime.seconds = aim.travel[row] + 0.13;
					mesh.asset = MeshAsset.Projectile;
					material.red = material.green = material.blue = 1;
				});
				cooldown.remaining[row] = 1 / rates.shotsPerSecond[row];
			}
		}
	}).after(rotateTurrets);
