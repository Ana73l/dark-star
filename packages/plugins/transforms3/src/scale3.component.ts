import { component, f32 } from '@dark-star/ecs';

/**
 * Stores an entity's scale as a 3D vector `(x, y, z)` of independent multipliers.
 *
 * @remarks
 * Each `f32` field is a dimensionless scale factor along its axis. Set all
 * three fields to `1` to preserve the original size, or use equal positive
 * factors to resize uniformly. A zero factor collapses that dimension, while
 * a negative factor reverses coordinates along the axis.
 */
export const Scale3 = component({ x: f32, y: f32, z: f32 }).meta({
    displayName: 'Scale3',
    name: '@dark-star/transforms3/Scale3',
    description: 'Stores independent scale factors along the three axes.'
});
