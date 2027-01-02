import { EntityCommands, NIL_ID, SystemLocal, Time, query, read, write } from '@dark-star/ecs';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { MUZZLE_LENGTH } from '../building/tower';
import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { rotationFromAngles } from '../math/rotation';
import { ProjectilePrefab, projectileFields } from '../prefabs/projectile.prefab';
import { BattlefieldMeshes } from '../scene/battlefield-meshes.singleton';

import { aimTurrets, PROJECTILE_SPEED } from './aim.system';
import { Damage } from './damage.component';
import { FireCooldown } from './fire-cooldown.component';
import { FireRate } from './fire-rate.component';
import { Target } from './target.component';
import { Turret } from './turret.component';

const orientation = SystemLocal(() => rotationFromAngles(0, 0));

const angleDifference = (desired: number, current: number): number =>
	Math.atan2(Math.sin(desired - current), Math.cos(desired - current));

export const rotateTurrets = query()
	.with(Turret, Rotation3)
	.select(write(Turret), write(Rotation3))
	.system([read(Time), read(MatchState), orientation], (turrets, time, match, pose) => {
		if (!simulating(match)) {
			return;
		}
		const limit = 2.8 * time.deltaSeconds;
		for (const [count, aim, rotation] of turrets) {
			for (let row = 0; row < count; row++) {
				const turn = angleDifference(aim.yaw[row], aim.currentYaw[row]);
				aim.currentYaw[row] += Math.max(-limit, Math.min(limit, turn));
				const pitch = aim.pitch[row] - aim.currentPitch[row];
				aim.currentPitch[row] += Math.max(-limit, Math.min(limit, pitch));
				rotationFromAngles(aim.currentYaw[row], aim.currentPitch[row], pose);
				rotation.x[row] = pose.x;
				rotation.y[row] = pose.y;
				rotation.z[row] = pose.z;
				rotation.w[row] = pose.w;
			}
		}
	})
	.after(aimTurrets)
	.forceOnMainThread();

export const fire = query()
	.with(Turret, Position3, Rotation3, Target, FireRate, FireCooldown, Damage)
	.select(
		read(Position3),
		read(Target),
		read(FireRate),
		write(FireCooldown),
		read(Damage),
		read(Turret)
	)
	.system(
		[EntityCommands, read(Time), read(MatchState), read(BattlefieldMeshes)],
		(towers, commands, time, match, meshes) => {
			if (!simulating(match)) {
				return;
			}
			const { deltaSeconds } = time;
			for (const [count, positions, targets, rates, cooldown, damages, aim] of towers) {
				for (let row = 0; row < count; row++) {
					const left = Math.max(0, cooldown.remaining[row] - deltaSeconds);
					cooldown.remaining[row] = left;
					const yaw = aim.currentYaw[row];
					const pitch = aim.currentPitch[row];
					if (
						left > 0 ||
						targets.entity[row] === NIL_ID ||
						Math.abs(angleDifference(aim.yaw[row], yaw)) > 0.008 ||
						Math.abs(aim.pitch[row] - pitch) > 0.008
					) {
						continue;
					}
					const horizontal = Math.cos(pitch);
					const dx = Math.sin(yaw) * horizontal;
					const dy = Math.sin(pitch);
					const dz = Math.cos(yaw) * horizontal;
					commands.spawn(
						ProjectilePrefab,
						projectileFields,
						(position, velocity, damage, lifetime, mesh, emitter) => {
							position.x = positions.x[row] + dx * MUZZLE_LENGTH;
							position.y = positions.y[row] + dy * MUZZLE_LENGTH;
							position.z = positions.z[row] + dz * MUZZLE_LENGTH;
							velocity.x = dx * PROJECTILE_SPEED;
							velocity.y = dy * PROJECTILE_SPEED;
							velocity.z = dz * PROJECTILE_SPEED;
							damage.value = damages.value[row];
							lifetime.seconds = aim.travel[row] + 0.13;
							mesh.asset = meshes.projectile;
							emitter.effect = meshes.projectileTrail;
						}
					);
					cooldown.remaining[row] = 1 / rates.shotsPerSecond[row];
				}
			}
		}
	)
	.after(rotateTurrets)
	.forceOnMainThread();
