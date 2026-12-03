import { component, f32 } from '@dark-star/ecs';

/**
 * Stores how quickly an entity's velocity changes along each of the three axes.
 *
 * @remarks
 * The `x`, `y`, and `z` fields are signed `f32` values in distance units per
 * second squared. Express them in the same coordinate frame as `Velocity3`.
 * In a scene with Y up and distances measured in meters, a `y` value of
 * `-9.81` represents downward acceleration from gravity.
 *
 * These fields describe ongoing acceleration, so `applyAcceleration3` uses
 * them again on the next tick. A steering system can replace them when the
 * direction or magnitude of acceleration changes.
 */
export const Acceleration3 = component({ x: f32, y: f32, z: f32 }).meta({
    displayName: 'Acceleration3',
    name: '@dark-star/kinematics3/Acceleration3',
    description: 'Stores a 3D acceleration vector in world units per second squared.'
});
