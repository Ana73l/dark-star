import { prefab, type ComponentData } from '@dark-star/ecs';
import { Point3 } from '@dark-star/geometry3';
import { Animation, Mesh } from '@dark-star/graphics';
import { Velocity3 } from '@dark-star/kinematics3';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { Armor } from '../combat/armor.component';
import { Enemy } from '../combat/enemy.tag';
import { Health } from '../combat/health.component';
import type { Wave } from '../config/battlefield';
import { Reward } from '../economy/reward.component';
import { PathId } from '../enemy-ai/path-id.component';
import { PathProgress } from '../enemy-ai/path-progress.component';
import { WaypointIndex } from '../enemy-ai/waypoint-index.component';
import { MoveSpeed } from '../movement/move-speed.component';
import type { CreatureModel } from '../scene/creature-models.resource';

/** Road speed in world units per second at the clips' authored playback rate. */
export const STRIDE_SPEED = 14;

/** Opening formations and reinforcements share the same movement, targeting and reward data. */
export const EnemyPrefab = prefab()
    .with(Enemy)
    .with(Point3)
    .with(Position3)
    .with(Rotation3)
    .with(Velocity3)
    .with(MoveSpeed)
    .with(Health)
    .with(Armor)
    .with(Reward)
    .with(PathId)
    .with(PathProgress)
    .with(WaypointIndex)
    .with(Mesh)
    .with(Animation, { loop: true });

export const enemyFields = [
    Position3,
    Rotation3,
    MoveSpeed,
    Health,
    Reward,
    PathId,
    PathProgress,
    WaypointIndex,
    Mesh,
    Animation
] as const;

/**
 * Assign a model and its own movement clip. A standalone gameplay world
 * skips model loading and leaves the visual components at their defaults.
 */
export const setEnemyModel = (
    mesh: ComponentData<typeof Mesh>,
    animation: ComponentData<typeof Animation>,
    models: readonly CreatureModel[],
    wave: Wave,
    index: number
): void => {
    const creature = wave.creatures[index % wave.creatures.length];
    const model = models[creature];
    if (model) {
        mesh.asset = model.asset;
        animation.clip = model.clips.move;
        animation.speed = wave.speed / STRIDE_SPEED;
    }
};
