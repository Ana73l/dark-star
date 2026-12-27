import { plugin } from '@dark-star/ecs';

import { ControlsPhase } from '../phases';

import { BaseHealth } from './base-health.component';
import { MatchState } from './match-state.component';
import { PauseRequested } from './pause-requested.event';
import { updatePause } from './update-pause.system';

export const CorePlugin = plugin((builder) => {
	builder
		.registerComponent(BaseHealth)
		.registerComponent(MatchState)
		.registerEvent(PauseRequested)
		.registerSystem(updatePause, ControlsPhase);
});
