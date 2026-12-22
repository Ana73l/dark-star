import { component, f32 } from '@dark-star/ecs';

/**
 * Stores the half-extents of a rectangular box along its local axes.
 *
 * @remarks
 * Each field measures the nonnegative distance from the center to a face
 * in the same units as the position. For a box measuring 6 by 4 by 2 units,
 * set `halfWidth` to `3`, `halfHeight` to `2`, and `halfDepth` to `1`.
 *
 * Store the center and orientation in separate components. Systems that
 * need world-space minima and maxima can store them in {@link Aabb3}.
 */
export const Box3 = component({
	halfWidth: f32,
	halfHeight: f32,
	halfDepth: f32
}).meta({
	displayName: 'Box3',
	name: '@dark-star/geometry3/Box3',
	description: 'Stores the half-extents of a 3D box along its local axes.'
});
