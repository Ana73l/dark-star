import { component, f32 } from '@dark-star/ecs';

/**
 * Stores an entity's scale as a 2D vector `(x, y)` of independent multipliers.
 *
 * @remarks
 * Each `f32` field is a dimensionless scale factor along its axis. Set both
 * fields to `1` to preserve the original size, or use equal positive factors
 * to resize uniformly. A zero factor collapses that dimension, while a
 * negative factor reverses coordinates along the axis.
 */
export const Scale2 = component({ x: f32, y: f32 }).meta({
    displayName: 'Scale2',
    name: '@dark-star/transforms2/Scale2',
    description: 'Stores independent scale factors along the two axes.'
});
