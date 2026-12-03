import type { Plugin } from '@dark-star/ecs';
import { Position2 } from '@dark-star/transforms2';

import { Acceleration2 } from './acceleration2.component';
import { applyAcceleration2 } from './apply-acceleration2.system';
import { integrateVelocity2 } from './integrate-velocity2.system';
import { Velocity2 } from './velocity2.component';

/**
 * Registers the 2D motion components and systems for a world.
 *
 * @remarks
 * Registers the shared {@link Position2} from `@dark-star/transforms2`,
 * {@link Velocity2}, and {@link Acceleration2}. The scheduled systems apply
 * acceleration before integrating position on each tick.
 */
export const Kinematics2: Plugin = (builder) => {
	builder
		.registerComponent(Position2)
		.registerComponent(Velocity2)
		.registerComponent(Acceleration2)
		.registerSystem(applyAcceleration2)
		.registerSystem(integrateVelocity2);
};
