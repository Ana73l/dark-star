import { component, f32 } from '@dark-star/ecs';

/**
 * Stores an entity's position as a 2D vector `(x, y)`.
 *
 * @remarks
 * Each signed `f32` field measures the offset from the origin along its axis.
 * An application defines the origin, the direction of each axis, and the
 * distance unit. Use the same coordinate frame and unit in movement,
 * rendering, and other systems that share the component.
 */
export const Position2 = component({ x: f32, y: f32 }).meta({
    displayName: 'Position2',
    name: '@dark-star/transforms2/Position2',
    description: 'Stores the x and y coordinates of a 2D position vector.'
});
