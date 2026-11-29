import { EntityCommands, query, read, write } from '@dark-star/ecs';
import { Entity } from '@dark-star/ecs';

import { MatchState, Time, simulating } from '../core/components';
import { applyMovement } from '../movement/apply-movement.system';

import { Projectile, Lifetime } from './components';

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
	}).after(applyMovement);
