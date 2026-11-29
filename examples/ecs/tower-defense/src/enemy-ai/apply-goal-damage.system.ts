import { EntityCommands, query, read, write } from '@dark-star/ecs';
import { Entity } from '@dark-star/ecs';

import { applyDamage } from '../combat/apply-damage.system';
import { Health } from '../combat/health.component';
import { BaseHealth } from '../core/base-health.component';
import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';

import { ReachedGoal } from './reached-goal.tag';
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
