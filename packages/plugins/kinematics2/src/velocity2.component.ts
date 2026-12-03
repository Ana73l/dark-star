import { component, f32 } from '@dark-star/ecs';

/**
 * Stores an entity's linear velocity as a 2D vector `(x, y)`.
 *
 * @remarks
 * Each signed `f32` field gives the velocity along its axis in distance units
 * per second. A zero value means there is no movement along that axis. Use
 * the same axis directions and distance unit as `Position2`.
 *
 * `integrateVelocity2` moves entities that have both `Position2` and
 * `Velocity2`. Add `Acceleration2` to let `applyAcceleration2` update the
 * velocity each tick.
 */
export const Velocity2 = component({ x: f32, y: f32 }).meta({
    displayName: 'Velocity2',
    name: '@dark-star/kinematics2/Velocity2',
    description: 'Stores a 2D velocity vector in world units per second.'
});
