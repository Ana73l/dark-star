import { query, read, write } from '@dark-star/ecs';

import { MatchState, Time, simulating } from '../core/components';
import { Velocity } from '../transforms/components';

import { Movement } from './components';

export const applyVelocity = query()
	.with(Movement, Velocity)
	.select(write(Movement), read(Velocity))
	.system([read(Time), read(MatchState)], (moveables, time, match) => {
		if (!simulating(match)) {
			return;
		}
		for (const [count, movements, velocities] of moveables) {
			for (let i = 0; i < count; i++) {
				movements.x[i] += velocities.x[i] * time.deltaSeconds;
				movements.y[i] += velocities.y[i] * time.deltaSeconds;
				movements.z[i] += velocities.z[i] * time.deltaSeconds;
			}
		}
	})
	.parallel();
