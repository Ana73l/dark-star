import { plugin } from '@dark-star/ecs';

import { Aabb2 } from './aabb2.component';
import { Box2 } from './box2.component';
import { Circle2 } from './circle2.component';
import { Point2 } from './point2.component';

/**
 * Registers the 2D geometry components for a world.
 *
 * @remarks
 * Attach {@link Point2}, {@link Box2}, or {@link Circle2} to describe a shape
 * at an entity's position. Use {@link Aabb2} for explicit bounds in world
 * coordinates. The plugin registers only these four descriptors. Register
 * any transforms and systems that interpret the geometry separately.
 *
 * @example
 * ```ts
 * import { createWorld } from '@dark-star/ecs';
 * import { Geometry2 } from '@dark-star/geometry2';
 *
 * const world = await createWorld()
 * 	.addPlugin(Geometry2)
 * 	.build();
 * ```
 */
export const Geometry2 = plugin((builder) => {
	builder
		.registerComponent(Point2)
		.registerComponent(Box2)
		.registerComponent(Circle2)
		.registerComponent(Aabb2);
}).meta({
	name: '@dark-star/geometry2/Geometry2',
	displayName: '2D Geometry',
	description: 'Registers 2D points, boxes, circles, and axis-aligned bounds.'
});
