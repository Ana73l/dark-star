import { EntityCommands, entityLookup, read, system, write } from '@dark-star/ecs';

import { Reward } from '../economy/reward.component';
import { ProjectileHit } from '../projectiles/projectile-hit.event';
import { projectileHit } from '../projectiles/projectile-hit.system';

import { Health } from './health.component';
import { EnemyKilled } from './enemy-killed.event';

const targets = entityLookup(write(Health), read(Reward));

export const applyDamage = system(
    [read(ProjectileHit), targets, EntityCommands, write(EnemyKilled)],
    (hits, lookup, commands, killed) => {
        hits.each(({ target, amount }) => {
            const health = lookup.get(target, Health);
            if (!health || health.current <= 0) {
                return;
            }
            health.current = Math.max(0, health.current - amount);
            if (health.current === 0) {
                killed.emit({ entity: target, reward: lookup.get(target, Reward)?.value ?? 0 });
                commands.destroy(target);
            }
        });
    }
).after(projectileHit);
