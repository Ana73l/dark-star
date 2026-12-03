import { plugin } from '@dark-star/ecs';

import { Position3 } from './position3.component';
import { Rotation3 } from './rotation3.component';
import { Scale3 } from './scale3.component';

/**
 * Registers the 3D transform components for a world.
 *
 * @remarks
 * Registers {@link Position3}, {@link Rotation3}, and {@link Scale3} so
 * systems can share the same position, orientation, and scale data. Attach
 * the components each entity needs when spawning it.
 *
 * @example
 * ```ts
 * import { createWorld } from '@dark-star/ecs';
 * import { Transforms3 } from '@dark-star/transforms3';
 *
 * const world = await createWorld()
 * 	.addPlugin(Transforms3)
 * 	.build();
 * ```
 */
export const Transforms3 = plugin((builder) => {
    builder.registerComponent(Position3).registerComponent(Rotation3).registerComponent(Scale3);
}).meta({
	name: '@dark-star/transforms3/Transforms3',
	displayName: '3D Transforms',
	description: 'Registers 3D position, quaternion rotation, and scale components.'
});
