import { component, f32 } from '@dark-star/ecs';

/**
 * Stores an entity's linear acceleration as a 2D vector `(x, y)`.
 *
 * @remarks
 * Each signed `f32` field gives the change in velocity along its axis per
 * second, expressed in distance units per second squared. Use the same
 * coordinate frame and distance unit as `Velocity2`.
 *
 * `applyAcceleration2` leaves these fields intact after updating velocity.
 * Set a field to zero when acceleration along that axis should stop.
 */
export const Acceleration2 = component({ x: f32, y: f32 }).meta({
    displayName: 'Acceleration2',
    name: '@dark-star/kinematics2/Acceleration2',
    description: 'Stores a 2D acceleration vector in world units per second squared.'
});
