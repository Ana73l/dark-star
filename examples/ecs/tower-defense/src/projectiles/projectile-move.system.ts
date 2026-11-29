import { EntityCommands, query, read, write } from '@dark-star/ecs';
import { Entity } from '@dark-star/ecs';

import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { Time } from '../core/time.component';
import { applyMovement } from '../movement/apply-movement.system';

import { Lifetime } from './lifetime.component';
import { Projectile } from './projectile.tag';

export const projectileMove = query()
    .with(Projectile, Lifetime)
    .select(read(Entity), write(Lifetime))
    .system([read(Time), EntityCommands, read(MatchState)], (projectiles, time, commands, match) => {
        if (!simulating(match)) {
            return;
        }
        const delta = time.deltaSeconds;

        for (const [count, entities, lifetimes] of projectiles) {
            for (let i = 0; i < count; i++) {
                const next = lifetimes.seconds[i] - delta;
                if (next > 0) {
                    lifetimes.seconds[i] = next;
                    continue;
                }

                const entityId = entities[i];
                commands.destroy(entityId);
            }
        }
    })
    .after(applyMovement);
