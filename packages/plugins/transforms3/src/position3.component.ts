import { component, f32 } from '@dark-star/ecs';

/**
 * Stores an entity's position as a 3D vector `(x, y, z)`.
 *
 * @remarks
 * Each signed `f32` field measures the offset from the origin along its axis.
 * An application defines the origin, the distance unit, and which direction
 * each axis points. A movement system and a renderer must interpret the
 * coordinates in the same frame to agree on the entity's location.
 */
export const Position3 = component({ x: f32, y: f32, z: f32 }).meta({
    displayName: 'Position3',
    name: '@dark-star/transforms3/Position3',
    description: 'Stores the x, y, and z coordinates of a 3D position vector.'
});
