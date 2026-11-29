import { Entity, EntityCommands, NIL_ID, query, read, write } from '@dark-star/ecs';

import { Damage } from '../combat/damage.component';
import { EnemyGrid } from '../combat/enemy-grid';
import { rebuildEnemyGrid } from '../combat/rebuild-enemy-grid.system';
import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { Position } from '../transforms/position.component';

import { Lifetime } from './lifetime.component';
import { Projectile } from './projectile.tag';
import { ProjectileHit } from './projectile-hit.event';
import { projectileMove } from './projectile-move.system';

const HIT_RADIUS = 1.3;

export const projectileHit = query()
    .with(Projectile, Position, Damage, Lifetime)
    .select(Entity, read(Position), read(Damage), read(Lifetime))
    .system(
        [read(EnemyGrid), EntityCommands, write(ProjectileHit), read(MatchState)],
        (projectiles, grid, commands, hits, match) => {
            if (!simulating(match)) {
                return;
            }
            for (const [count, ids, positions, damages, lifetimes] of projectiles) {
                for (let row = 0; row < count; row++) {
                    if (lifetimes.seconds[row] <= 0) {
                        continue;
                    }
                    const x = positions.x[row];
                    const y = positions.y[row];
                    const z = positions.z[row];
                    const target = grid.nearest(x, y, z, HIT_RADIUS);
                    if (target !== NIL_ID) {
                        hits.emit({ target, amount: damages.value[row], x, y, z });
                        commands.destroy(ids[row]);
                    }
                }
            }
        }
    )
    .after(rebuildEnemyGrid, projectileMove);
