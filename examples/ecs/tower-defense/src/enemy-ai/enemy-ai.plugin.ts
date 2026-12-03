import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { MoveSpeed } from '../movement/move-speed.component';

import { applyGoalDamage } from './apply-goal-damage.system';
import { followPath } from './follow-path.system';
import { markReachedGoal } from './mark-reached-goal.system';
import { PathId } from './path-id.component';
import { PathProgress } from './path-progress.component';
import { ReachedGoal } from './reached-goal.tag';
import { WaveConfig } from './wave-config.component';
import { WaypointIndex } from './waypoint-index.component';
import { spawnWave } from './spawn-wave.system';

export const EnemyAiPlugin = (worldBuilder: WorldBuilder<WorldContext>): void => {
	worldBuilder
		.registerComponent(MoveSpeed)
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
