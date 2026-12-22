import { component, f32 } from '@dark-star/ecs';

/**
 * Stores the half-extents of a rectangle along its local axes.
 *
 * @remarks
 * Each field measures the nonnegative distance from the center to an edge
 * in the same units as the position. For a rectangle 6 units wide and 4 units high,
 * set `halfWidth` to `3` and `halfHeight` to `2`.
 *
 * Store the center and orientation in separate components. Systems that
 * need world-space minima and maxima can store them in {@link Aabb2}.
 */
export const Box2 = component({
	halfWidth: f32,
	halfHeight: f32
}).meta({
	displayName: 'Box2',
	name: '@dark-star/geometry2/Box2',
	description: 'Stores the half-extents of a 2D box along its local axes.'
});
