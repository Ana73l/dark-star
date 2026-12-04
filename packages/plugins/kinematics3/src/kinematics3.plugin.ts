import { plugin } from '@dark-star/ecs';
import { Position3 } from '@dark-star/transforms3';

import { Acceleration3 } from './acceleration3.component';
import { applyAcceleration3 } from './apply-acceleration3.system';
import { integrateVelocity3 } from './integrate-velocity3.system';
import { Velocity3 } from './velocity3.component';

/** Registers the components and systems that advance 3D motion each tick. */
export const Kinematics3 = plugin((builder) => {
    builder
        .registerComponent(Position3)
        .registerComponent(Velocity3)
        .registerComponent(Acceleration3)
        .registerSystem(applyAcceleration3)
        .registerSystem(integrateVelocity3);
}).meta({
    name: '@dark-star/kinematics3/Kinematics3',
    displayName: '3D Kinematics',
    description:
        'Registers 3D motion components and systems that apply acceleration to velocity and velocity to position.'
});
