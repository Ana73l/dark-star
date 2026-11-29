import { query, read, write } from '@dark-star/ecs';

import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { Position } from '../transforms/position.component';

import { Movement } from './movement.component';
import { applyVelocity } from './apply-velocity.system';

export const applyMovement = query()
	.with(Movement, Position)
	.select(read(Movement), write(Position))
	.system([read(MatchState)], (moveables, match) => {
		if (!simulating(match)) {
			return;
		}
		for (const [count, movements, positions] of moveables) {
			for (let i = 0; i < count; i++) {
				positions.x[i] = movements.x[i];
				positions.y[i] = movements.y[i];
				positions.z[i] = movements.z[i];
			}
		}
	})
	.parallel()
	.after(applyVelocity);
