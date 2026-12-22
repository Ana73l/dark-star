import { archetype } from '@dark-star/ecs';
import type { EntityId, World } from '@dark-star/ecs';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { Damage } from '../combat/damage.component';
import { FireCooldown } from '../combat/fire-cooldown.component';
import { FireRate } from '../combat/fire-rate.component';
import { Range } from '../combat/range.component';
import { Target } from '../combat/target.component';
import { Turret } from '../combat/turret.component';
import { Material } from '../renderer/material.component';
import { Mesh, MeshAsset } from '../renderer/mesh.component';
import { rotationFromAngles } from '../transforms/rotation';

import { ChildOf } from './child-of.relationship';
import { TowerBase } from './tower-base.tag';
import { TowerLevel } from './tower-level.component';
import { TOWER_LEVELS } from './tower-levels';

export const TURRET_HEIGHT = 5.2;
export const MUZZLE_LENGTH = 6.7;

const BaseShape = archetype(TowerBase, Position3, Mesh, Material);
const TurretShape = archetype(
    Position3,
    Rotation3,
    Mesh,
    Material,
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
    registry: World['registry'],
    x: number,
    y: number,
    z: number,
    yaw: number
): EntityId => {
    const base = registry.createEntity(BaseShape, (position, mesh, material) => {
        position.x = x;
        position.y = y;
        position.z = z;
        mesh.asset = MeshAsset.TowerBase;
        material.red = material.green = material.blue = 1;
    });
    return registry.createEntity(
        [...TurretShape.components, ChildOf(base)],
        (
            position,
            rotation,
            mesh,
            material,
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
            position.y = y;
            position.z = z + TURRET_HEIGHT;
            turret.currentYaw = turret.yaw = turret.homeYaw = yaw;
            turret.currentPitch = turret.pitch = 0;
            rotationFromAngles(turret.currentYaw, turret.currentPitch, rotation);
            mesh.asset = MeshAsset.Turret;
            material.red = material.green = material.blue = 1;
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
