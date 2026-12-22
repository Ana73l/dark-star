import { component, f32 } from '@dark-star/ecs';

/**
 * Stores the radius of a sphere centered at an entity's position.
 *
 * @remarks
 * The radius is the nonnegative distance from the center to the surface.
 * Use the same distance unit as the position. A sphere with diameter `10`
 * has radius `5`. Rotation about the center leaves the shape unchanged.
 * Store the center separately, for example in `Position3`.
 */
export const Sphere3 = component({ radius: f32 }).meta({
	displayName: 'Sphere3',
	name: '@dark-star/geometry3/Sphere3',
	description: 'Stores the radius of a 3D sphere.'
});
