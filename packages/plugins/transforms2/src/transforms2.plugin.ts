import { plugin } from '@dark-star/ecs';

import { Position2 } from './position2.component';
import { Rotation2 } from './rotation2.component';
import { Scale2 } from './scale2.component';

/**
 * Registers the 2D transform components for a world.
 *
 * @remarks
 * Registers {@link Position2}, {@link Rotation2}, and {@link Scale2} so
 * systems can share the same position, orientation, and scale data. Attach
 * the components each entity needs when spawning it.
 *
 * @example
 * ```ts
 * import { createWorld } from '@dark-star/ecs';
 * import { Transforms2 } from '@dark-star/transforms2';
 *
 * const world = await createWorld()
 * 	.addPlugin(Transforms2)
 * 	.build();
 * ```
 */
export const Transforms2 = plugin((builder) => {
    builder
		.registerComponent(Position2)
		.registerComponent(Rotation2)
		.registerComponent(Scale2);
}).meta({
	name: '@dark-star/transforms2/Transforms2',
	displayName: '2D Transforms',
	description: 'Registers 2D position, angle, and scale components.'
});
