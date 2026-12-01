import { component, float32 } from '@dark-star/ecs';
import type { Field, SoAComponent, WorldBuilder, WorldContext } from '@dark-star/ecs';

type VectorSchema = { x: Field<number>; y: Field<number>; z: Field<number> };

/**
 * Stores an entity's 3D position vector `(x, y, z)` with Float32 coordinates.
 *
 * @remarks
 * Use the same coordinate frame and distance units in systems that read or write this component.
 */
export const Position3: SoAComponent<VectorSchema> = component({ x: float32, y: float32, z: float32 });

/**
 * Stores an entity's 3D orientation as a unit quaternion with Float32 fields in `x`, `y`, `z`, `w` order.
 *
 * @remarks
 * The `x`, `y`, and `z` fields form the vector part, and `w` is the scalar part.
 * Use `(0, 0, 0, 1)` for the identity rotation. Systems that compose rotations should
 * normalize the result as needed before writing it back.
 */
export const Rotation3: SoAComponent<VectorSchema & { w: Field<number> }> = component({
    x: float32,
    y: float32,
    z: float32,
    w: float32
});

/**
 * Stores an entity's 3D scale vector `(x, y, z)` with one Float32 factor per axis.
 *
 * @remarks
 * Scale factors are dimensionless. Initialize the vector to `(1, 1, 1)` for unit scale.
 * A factor of `0` collapses its axis, and a negative factor reverses it.
 */
export const Scale3: SoAComponent<VectorSchema> = component({ x: float32, y: float32, z: float32 });

/**
 * Registers the 3D transform components {@link Position3}, {@link Rotation3}, and {@link Scale3}.
 *
 * @param builder - World builder that receives the component registrations.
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
export const Transforms3 = (builder: WorldBuilder<WorldContext>): void => {
    builder
        .registerComponent(Position3)
        .registerComponent(Rotation3)
        .registerComponent(Scale3);
};
