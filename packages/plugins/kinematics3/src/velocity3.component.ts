import { component, f32 } from '@dark-star/ecs';

/**
 * Stores the rate and direction of an entity's 3D movement.
 *
 * @remarks
 * The `x`, `y`, and `z` fields are signed `f32` values in distance units per
 * second. Use the same coordinate frame and distance unit as `Position3`.
 * A value of `0` on one axis means there is no movement along that axis.
 *
 * Attach `Velocity3` and `Position3` to an entity to include it in
 * `integrateVelocity3`. Give the entity `Acceleration3` as well to let
 * `applyAcceleration3` update its velocity over time.
 */
export const Velocity3 = component({ x: f32, y: f32, z: f32 }).meta({
    displayName: 'Velocity3',
    name: '@dark-star/kinematics3/Velocity3',
    description: 'Stores a 3D velocity vector in world units per second.'
});
