import { Entity, EntityCommands, Time, query, read, write } from '@dark-star/ecs';
import { integrateVelocity3 } from '@dark-star/kinematics3';

import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';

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
	.after(integrateVelocity3);
