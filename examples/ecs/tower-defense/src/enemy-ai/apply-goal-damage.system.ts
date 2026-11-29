import { EntityCommands, query, read, write } from '@dark-star/ecs';
import { Entity } from '@dark-star/ecs';

import { applyDamage } from '../combat/apply-damage.system';
import { Health } from '../combat/components';
import { BaseHealth, MatchState, simulating } from '../core/components';

import { ReachedGoal } from './components';
import { markReachedGoal } from './mark-reached-goal.system';

export const applyGoalDamage = query()
	.with(ReachedGoal, Health)
	.select(read(Entity), read(Health))
	.system([EntityCommands, write(BaseHealth), read(MatchState)], (targets, commands, baseHealth, match) => {
		if (!simulating(match)) {
			return;
		}
		for (const [count, entities, health] of targets) {
			for (let i = 0; i < count; i++) {
				const entityId = entities[i];
				commands.destroy(entityId);
				if (baseHealth.current > 0 && health.current[i] > 0) {
					baseHealth.current -= 1;
				}
			}
		}
	})
	.after(markReachedGoal, applyDamage);
