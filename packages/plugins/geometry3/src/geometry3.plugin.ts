import { plugin } from '@dark-star/ecs';

import { Aabb3 } from './aabb3.component';
import { Box3 } from './box3.component';
import { Sphere3 } from './sphere3.component';
import { Point3 } from './point3.component';

/**
 * Registers the 3D geometry components for a world.
 *
 * @remarks
 * Attach {@link Point3}, {@link Box3}, or {@link Sphere3} to describe a shape
 * at an entity's position. Use {@link Aabb3} for explicit bounds in world
 * coordinates. The plugin registers only these four descriptors. Register
 * any transforms and systems that interpret the geometry separately.
 *
 * @example
 * ```ts
 * import { createWorld } from '@dark-star/ecs';
 * import { Geometry3 } from '@dark-star/geometry3';
 *
 * const world = await createWorld()
 * 	.addPlugin(Geometry3)
 * 	.build();
 * ```
 */
export const Geometry3 = plugin((builder) => {
	builder
		.registerComponent(Point3)
		.registerComponent(Box3)
		.registerComponent(Sphere3)
		.registerComponent(Aabb3);
}).meta({
	name: '@dark-star/geometry3/Geometry3',
	displayName: '3D Geometry',
	description: 'Registers 3D points, boxes, spheres, and axis-aligned bounds.'
});
