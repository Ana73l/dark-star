import { component, float32 } from '@dark-star/ecs';
import type { Field, SoAComponent, WorldBuilder, WorldContext } from '@dark-star/ecs';

type VectorSchema = { x: Field<number>; y: Field<number> };

/**
 * Stores an entity's 2D position vector `(x, y)` with Float32 coordinates.
 *
 * @remarks
 * Use the same coordinate frame and distance units in systems that read or write this component.
 */
export const Position2: SoAComponent<VectorSchema> = component({ x: float32, y: float32 });

/**
 * Stores an entity's 2D rotation as a Float32 angle in `radians`.
 *
 * @remarks
 * An angle of `0` is the identity rotation and `2 * Math.PI` is one full turn.
 * Use a consistent orientation for the coordinate axes in systems that interpret the angle.
 */
export const Rotation2: SoAComponent<{ radians: Field<number> }> = component({ radians: float32 });

/**
 * Stores an entity's 2D scale vector `(x, y)` with one Float32 factor per axis.
 *
 * @remarks
 * Scale factors are dimensionless. Initialize the vector to `(1, 1)` for unit scale.
 * A factor of `0` collapses its axis, and a negative factor reverses it.
 */
export const Scale2: SoAComponent<VectorSchema> = component({ x: float32, y: float32 });

/**
 * Registers the 2D transform components {@link Position2}, {@link Rotation2}, and {@link Scale2}.
 *
 * @param builder - World builder that receives the component registrations.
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
export const Transforms2 = (builder: WorldBuilder<WorldContext>): void => {
    builder
        .registerComponent(Position2)
        .registerComponent(Rotation2)
        .registerComponent(Scale2);
};
