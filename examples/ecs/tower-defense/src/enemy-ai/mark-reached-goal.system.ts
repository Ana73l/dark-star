import { EntityCommands, query, read } from '@dark-star/ecs';
import { Entity } from '@dark-star/ecs';

import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';

import { getPathLength } from './path-data';
import { PathId } from './path-id.component';
import { ReachedGoal } from './reached-goal.tag';
import { WaypointIndex } from './waypoint-index.component';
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
    .parallel()
    .after(followPath);
