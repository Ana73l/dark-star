import { plugin } from '@dark-star/ecs';

import { ControlsPhase } from '../phases';

import { PauseRequested } from './pause-requested.event';
import { updatePause } from './update-pause.system';

export const CorePlugin = plugin((builder) => {
	builder
		.registerEvent(PauseRequested)
		.registerSystem(updatePause, ControlsPhase);
});
