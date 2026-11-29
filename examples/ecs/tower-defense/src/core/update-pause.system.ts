import { system, write } from '@dark-star/ecs';

import { MatchState } from './match-state.component';
import { PauseRequested } from './pause-requested.event';

export const updatePause = system([write(PauseRequested), write(MatchState)], (requests, match) => {
	if (requests.count > 0) {
		match.paused ^= requests.count % 2;
		requests.clear();
	}
});
