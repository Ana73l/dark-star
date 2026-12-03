import { component, f32 } from '@dark-star/ecs';

/**
 * Stores an entity's orientation as a unit quaternion `(x, y, z, w)`.
 *
 * @remarks
 * The `f32` fields `x`, `y`, and `z` form the vector part, and `w` is the
 * scalar part. For a rotation about a unit axis, multiply that axis by the
 * sine of half the angle to obtain the vector part. Set `w` to the cosine
 * of the same half-angle.
 *
 * Set `(0, 0, 0, 1)` for the identity rotation. When composing rotations,
 * normalize the result as needed before writing it back.
 */
export const Rotation3 = component({ x: f32, y: f32, z: f32, w: f32 }).meta({
    displayName: 'Rotation3',
    name: '@dark-star/transforms3/Rotation3',
    description: 'Stores a 3D orientation as a unit quaternion in x, y, z, w order.'
});
