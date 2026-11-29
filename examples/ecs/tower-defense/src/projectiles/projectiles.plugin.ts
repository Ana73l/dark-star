import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { Lifetime } from './lifetime.component';
import { Projectile } from './projectile.tag';
import { ProjectileHit } from './projectile-hit.event';
import { projectileHit } from './projectile-hit.system';
import { projectileMove } from './projectile-move.system';

export const ProjectilesPlugin = (builder: WorldBuilder<WorldContext>): void => {
    builder
        .registerComponent(Projectile)
        .registerComponent(Lifetime)
        .registerEvent(ProjectileHit)
        .registerSystem(projectileMove)
        .registerSystem(projectileHit);
};
