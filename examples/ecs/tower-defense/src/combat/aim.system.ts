import { Entity, NIL_ID, entityLookup, query, read, write } from '@dark-star/ecs';
import { Velocity3 } from '@dark-star/kinematics3';
import { Position3 } from '@dark-star/transforms3';

import { ChildOf } from '../building/child-of.relationship';
import { MUZZLE_LENGTH, TURRET_HEIGHT } from '../building/tower';
import { TowerBase } from '../building/tower-base.tag';
import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';

import { EnemyIndex } from './enemy-index';
import { Range } from './range.component';
import { Target } from './target.component';
import { Turret } from './turret.component';

export const PROJECTILE_SPEED = 92;
const children = query().with(Turret, Position3, ChildOf('$base')).select(write(Position3));
const targetLookup = entityLookup(read(Position3), read(Velocity3));

export const positionTurrets = query()
    .with(TowerBase, Position3)
    .select(Entity, read(Position3))
    .system([children, read(MatchState)], (bases, turrets, match) => {
        if (!simulating(match)) {
            return;
        }
        for (const [count, ids, position] of bases) {
            for (let row = 0; row < count; row++) {
                for (const [parts, mount] of turrets.iterate(ids[row])) {
                    for (let part = 0; part < parts; part++) {
                        mount.x[part] = position.x[row];
                        mount.y[part] = position.y[row];
                        mount.z[part] = position.z[row] + TURRET_HEIGHT;
                    }
                }
            }
        }
    });

export const aimTurrets = query()
    .with(Turret, Position3, Range, Target)
    .select(read(Position3), read(Range), write(Target), write(Turret))
    .system([read(EnemyIndex), targetLookup, read(MatchState)], (towers, grid, lookup, match) => {
        if (!simulating(match)) {
            return;
        }
        for (const [count, position, ranges, targets, aim] of towers) {
            for (let row = 0; row < count; row++) {
                const x = position.x[row];
                const y = position.y[row];
                const z = position.z[row];
                const range = ranges.value[row];
                let id = targets.entity[row];
                let target = id === NIL_ID ? null : lookup.get(id, Position3);
                if (
                    !target ||
                    (target.x - x) ** 2 + (target.y - y) ** 2 + (target.z - z) ** 2 > range ** 2
                ) {
                    id = grid.nearest(x, y, z, range);
                    targets.entity[row] = id;
                    target = id === NIL_ID ? null : lookup.get(id, Position3);
                }
                if (!target) {
                    aim.yaw[row] = aim.homeYaw[row];
                    aim.pitch[row] = 0;
                    aim.travel[row] = 0;
                    continue;
                }

                let dx = target.x - x;
                let dy = target.y - y;
                let dz = target.z - z;
                const velocity = lookup.get(id, Velocity3);
                const vx = velocity?.x ?? 0;
                const vy = velocity?.y ?? 0;
                const vz = velocity?.z ?? 0;
                // The projectile covers speed × time after leaving the barrel tip.
                const a = vx * vx + vy * vy + vz * vz - PROJECTILE_SPEED ** 2;
                const b = dx * vx + dy * vy + dz * vz - MUZZLE_LENGTH * PROJECTILE_SPEED;
                const c = dx * dx + dy * dy + dz * dz - MUZZLE_LENGTH ** 2;
                const travel = Math.max(0, (-b - Math.sqrt(Math.max(0, b * b - a * c))) / a);
                dx += vx * travel;
                dy += vy * travel;
                dz += vz * travel;
                aim.yaw[row] = Math.atan2(dy, dx);
                aim.pitch[row] = Math.atan2(dz, Math.hypot(dx, dy));
                aim.travel[row] = travel;
            }
        }
    })
    .after(positionTurrets, EnemyIndex.rebuild);
