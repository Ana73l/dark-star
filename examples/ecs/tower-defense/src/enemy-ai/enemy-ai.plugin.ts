import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { applyGoalDamage } from './apply-goal-damage.system';
import { followPath } from './follow-path.system';
import { markReachedGoal } from './mark-reached-goal.system';
import { PathId, PathProgress, ReachedGoal, WaypointIndex, WaveConfig } from './components';
import { spawnWave } from './spawn-wave.system';

export const EnemyAiPlugin = (worldBuilder: WorldBuilder<WorldContext>): void => {
	worldBuilder
		.registerComponent(PathId)
		.registerComponent(PathProgress)
		.registerComponent(ReachedGoal)
		.registerComponent(WaypointIndex)
		.registerComponent(WaveConfig)
		.registerSystem(spawnWave)
		.registerSystem(followPath)
		.registerSystem(markReachedGoal)
		.registerSystem(applyGoalDamage);
};
