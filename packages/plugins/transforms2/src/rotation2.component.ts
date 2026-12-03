import { component, f32 } from '@dark-star/ecs';

/**
 * Stores an entity's orientation in a plane as an angle in radians.
 *
 * @remarks
 * The `radians` field is an `f32` angle measured from a reference direction.
 * A value of `0` leaves the entity aligned with that direction, and
 * `2 * Math.PI` represents one full turn. Systems that share the angle
 * should agree on the reference direction and which way a positive angle turns.
 */
export const Rotation2 = component({ radians: f32 }).meta({
    displayName: 'Rotation2',
    name: '@dark-star/transforms2/Rotation2',
    description: 'Stores a 2D orientation angle in radians.'
});
