import { EntityCommands, query, read } from '@dark-star/ecs';
import { Entity } from '@dark-star/ecs';

import { MatchState, simulating } from '../core/components';

import { getPathLength } from './path-data';
import { PathId, ReachedGoal, WaypointIndex } from './components';
import { followPath } from './follow-path.system';

export const markReachedGoal = query()
	.with(PathId, WaypointIndex)
	.without(ReachedGoal)
	.select(read(Entity), read(PathId), read(WaypointIndex))
	.system([EntityCommands, read(MatchState)], (entities, commands, match) => {
		if (!simulating(match)) {
			return;
		}
		for (const [count, entityIds, pathIds, waypointIndexes] of entities) {
			for (let i = 0; i < count; i++) {
				const pathLength = getPathLength(pathIds.value[i]);
				if (pathLength === 0) {
					continue;
				}

				if (waypointIndexes.value[i] < pathLength) {
					continue;
				}

				const entityId = entityIds[i];
				commands.attach(entityId, ReachedGoal);
			}
		}
	})
	.after(followPath);
