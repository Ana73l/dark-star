import { plugin } from '@dark-star/ecs';

import { Acceleration3 } from './acceleration3.component';
import { applyAcceleration3 } from './apply-acceleration3.system';
import { integrateVelocity3 } from './integrate-velocity3.system';
import { Velocity3 } from './velocity3.component';

/**
 * Registers the 3D motion components and systems for a world.
 *
 * @remarks
 * Add `Transforms3` or register `Position3` directly to supply the position
 * component. This plugin registers {@link Velocity3} and {@link Acceleration3}
 * and applies acceleration before integrating position on each tick.
 */
export const Kinematics3 = plugin((builder) => {
	builder
		.registerComponent(Velocity3)
		.registerComponent(Acceleration3)
		.registerSystem(applyAcceleration3)
		.registerSystem(integrateVelocity3);
}).meta({
	name: '@dark-star/kinematics3/Kinematics3',
	displayName: '3D Kinematics',
	description: 'Registers 3D motion components and systems that apply acceleration to velocity and velocity to position.'
});
