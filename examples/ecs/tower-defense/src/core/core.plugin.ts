import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { BaseHealth, MatchState, Time } from './components';
import { PauseRequested } from './pause-requested.event';
import { updatePause } from './update-pause.system';

export const CorePlugin = (builder: WorldBuilder<WorldContext>): void => {
	builder.registerComponent(BaseHealth).registerComponent(Time).registerComponent(MatchState)
		.registerEvent(PauseRequested).registerSystem(updatePause);
};
