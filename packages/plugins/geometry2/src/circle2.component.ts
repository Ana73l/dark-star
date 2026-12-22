import { component, f32 } from '@dark-star/ecs';

/**
 * Stores the radius of a circle centered at an entity's position.
 *
 * @remarks
 * The radius is the nonnegative distance from the center to the circumference.
 * Use the same distance unit as the position. A circle with diameter `10`
 * has radius `5`. Rotation about the center leaves the shape unchanged.
 * Store the center separately, for example in `Position2`.
 */
export const Circle2 = component({ radius: f32 }).meta({
	displayName: 'Circle2',
	name: '@dark-star/geometry2/Circle2',
	description: 'Stores the radius of a 2D circle.'
});
