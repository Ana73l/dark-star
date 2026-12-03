import { Time, query, read, write } from '@dark-star/ecs';
import { Position2 } from '@dark-star/transforms2';

import { applyAcceleration2 } from './apply-acceleration2.system';
import { Velocity2 } from './velocity2.component';

/**
 * Advances the position of entities with {@link Position2} and {@link Velocity2}.
 *
 * @remarks
 * Reads velocity and adds `velocity × deltaSeconds` to the stored position
 * on each axis. The built-in `Time` singleton supplies the delta. A zero
 * delta leaves position unchanged.
 *
 * `Kinematics2` registers this as a parallel query system. It runs after
 * {@link applyAcceleration2}, so entities with acceleration move at their
 * updated velocity. Entities with `Position2` and `Velocity2` alone move at
 * their current velocity.
 */
export const integrateVelocity2 = query()
    .with(Position2, Velocity2)
    .select(write(Position2), read(Velocity2))
    .system([read(Time)], (rows, time) => {
        const { deltaSeconds } = time;
        if (deltaSeconds === 0) {
            return;
        }

        for (const [count, positions, velocities] of rows) {
            const { x: positionsX, y: positionsY } = positions;
            const { x: velocitiesX, y: velocitiesY } = velocities;

            for (let row = 0; row < count; row++) {
                positionsX[row] += velocitiesX[row] * deltaSeconds;
                positionsY[row] += velocitiesY[row] * deltaSeconds;
            }
        }
    })
    .meta({
        displayName: 'Integrate 2D Velocity',
        name: '@dark-star/kinematics2/integrateVelocity2',
        description: 'Updates 2D position from velocity and the current tick delta.'
    })
    .parallel()
    .after(applyAcceleration2);
