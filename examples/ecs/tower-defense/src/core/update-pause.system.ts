import { system, write, type MainParameter } from '@dark-star/ecs';
import { applyAcceleration3, integrateVelocity3 } from '@dark-star/kinematics3';

import { MatchState } from './match-state.component';
import { PauseRequested } from './pause-requested.event';
import { simulating } from './simulating';

const SetKinematicsRunning: MainParameter<(running: boolean) => void> = {
	mainThreadOnly: true,
	// This only changes execution flags for the two systems ordered after updatePause.
	conflictsWith: () => false,
	resolve: (world) => (running) => {
		const update = running ? world.systems.resume : world.systems.pause;
		update(applyAcceleration3);
		update(integrateVelocity3);
	}
};

export const updatePause = system(
	[write(PauseRequested), write(MatchState), SetKinematicsRunning],
	(requests, match, setKinematicsRunning) => {
		if (requests.count > 0) {
			match.paused ^= requests.count % 2;
			requests.clear();
		}
		setKinematicsRunning(simulating(match));
	}
).before(applyAcceleration3, integrateVelocity3);
