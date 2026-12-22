import { plugin } from '@dark-star/ecs';

import { Acceleration2 } from './acceleration2.component';
import { applyAcceleration2 } from './apply-acceleration2.system';
import { integrateVelocity2 } from './integrate-velocity2.system';
import { Velocity2 } from './velocity2.component';

/**
 * Registers the 2D motion components and systems for a world.
 *
 * @remarks
 * Add `Transforms2` or register `Position2` directly to supply the position
 * component. This plugin registers {@link Velocity2} and {@link Acceleration2}
 * and applies acceleration before integrating position on each tick.
 */
export const Kinematics2 = plugin((builder) => {
	builder
		.registerComponent(Velocity2)
		.registerComponent(Acceleration2)
		.registerSystem(applyAcceleration2)
		.registerSystem(integrateVelocity2);
}).meta({
	name: '@dark-star/kinematics2/Kinematics2',
	displayName: '2D Kinematics',
	description: 'Registers 2D motion components and systems that apply acceleration to velocity and velocity to position.'
});
