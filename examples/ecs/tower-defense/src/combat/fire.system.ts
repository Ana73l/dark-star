import { EntityCommands, NIL_ID, Time, archetype, query, read, write } from '@dark-star/ecs';
import { Velocity3 } from '@dark-star/kinematics3';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { MUZZLE_LENGTH } from '../building/tower';
import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { Lifetime } from '../projectiles/lifetime.component';
import { Projectile } from '../projectiles/projectile.tag';
import { Material } from '../renderer/material.component';
import { Mesh, MeshAsset } from '../renderer/mesh.component';
import { rotationFromAngles } from '../transforms/rotation';

import { aimTurrets, PROJECTILE_SPEED } from './aim.system';
import { Damage } from './damage.component';
import { FireCooldown } from './fire-cooldown.component';
import { FireRate } from './fire-rate.component';
import { Target } from './target.component';
import { Turret } from './turret.component';

const ProjectileShape = archetype(
    Projectile,
    Position3,
    Velocity3,
    Damage,
    Lifetime,
    Mesh,
    Material
);
const angleDifference = (desired: number, current: number): number =>
    Math.atan2(Math.sin(desired - current), Math.cos(desired - current));

export const rotateTurrets = query()
    .with(Turret, Rotation3)
    .select(write(Turret), write(Rotation3))
    .system([read(Time), read(MatchState)], (turrets, time, match) => {
        if (!simulating(match)) {
            return;
        }
        const limit = 2.8 * time.deltaSeconds;
        const orientation = { x: 0, y: 0, z: 0, w: 1 };
        for (const [count, aim, rotation] of turrets) {
            for (let row = 0; row < count; row++) {
                const turn = angleDifference(aim.yaw[row], aim.currentYaw[row]);
                aim.currentYaw[row] += Math.max(-limit, Math.min(limit, turn));
                const pitch = aim.pitch[row] - aim.currentPitch[row];
                aim.currentPitch[row] += Math.max(-limit, Math.min(limit, pitch));
                rotationFromAngles(aim.currentYaw[row], aim.currentPitch[row], orientation);
                rotation.x[row] = orientation.x;
                rotation.y[row] = orientation.y;
                rotation.z[row] = orientation.z;
                rotation.w[row] = orientation.w;
            }
        }
    })
    .after(aimTurrets);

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
    .system([EntityCommands, read(Time), read(MatchState)], (towers, commands, time, match) => {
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
                const dx = Math.cos(yaw) * horizontal;
                const dy = Math.sin(yaw) * horizontal;
                const dz = Math.sin(pitch);
                commands.spawn(
                    ProjectileShape,
                    (position, velocity, damage, lifetime, mesh, material) => {
                        position.x = positions.x[row] + dx * MUZZLE_LENGTH;
                        position.y = positions.y[row] + dy * MUZZLE_LENGTH;
                        position.z = positions.z[row] + dz * MUZZLE_LENGTH;
                        velocity.x = dx * PROJECTILE_SPEED;
                        velocity.y = dy * PROJECTILE_SPEED;
                        velocity.z = dz * PROJECTILE_SPEED;
                        damage.value = damages.value[row];
                        lifetime.seconds = aim.travel[row] + 0.13;
                        mesh.asset = MeshAsset.Projectile;
                        material.red = material.green = material.blue = 1;
                    }
                );
                cooldown.remaining[row] = 1 / rates.shotsPerSecond[row];
            }
        }
    })
    .after(rotateTurrets);
