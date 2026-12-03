import { Time, query, read, write } from '@dark-star/ecs';
import { Position3 } from '@dark-star/transforms3';

import { applyAcceleration3 } from './apply-acceleration3.system';
import { Velocity3 } from './velocity3.component';

/**
 * Advances every entity with {@link Position3} and {@link Velocity3} by one simulation step.
 *
 * @remarks
 * For each axis, the system reads velocity and adds `velocity × deltaSeconds`
 * to position. It uses the delta from the built-in `Time` singleton and skips
 * the update when the delta is zero.
 *
 * `Kinematics3` registers this for parallel execution over query batches. It
 * runs after {@link applyAcceleration3}, so entities with acceleration move
 * using the velocity computed for this tick. Entities with just `Position3`
 * and `Velocity3` move at their current velocity.
 */
export const integrateVelocity3 = query()
    .with(Position3, Velocity3)
    .select(write(Position3), read(Velocity3))
    .system([read(Time)], (rows, time) => {
        const { deltaSeconds } = time;
        if (deltaSeconds === 0) {
            return;
        }

        for (const [count, positions, velocities] of rows) {
            const { x: positionsX, y: positionsY, z: positionsZ } = positions;
            const { x: velocitiesX, y: velocitiesY, z: velocitiesZ } = velocities;

            for (let row = 0; row < count; row++) {
                positionsX[row] += velocitiesX[row] * deltaSeconds;
                positionsY[row] += velocitiesY[row] * deltaSeconds;
                positionsZ[row] += velocitiesZ[row] * deltaSeconds;
            }
        }
    })
    .meta({
        displayName: 'Integrate 3D Velocity',
        name: '@dark-star/kinematics3/integrateVelocity3',
        description: 'Updates 3D position from velocity and the current tick delta.'
    })
    .parallel()
    .after(applyAcceleration3);
