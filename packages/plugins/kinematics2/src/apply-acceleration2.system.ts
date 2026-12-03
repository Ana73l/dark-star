import { Time, query, read, write } from '@dark-star/ecs';

import { Acceleration2 } from './acceleration2.component';
import { Velocity2 } from './velocity2.component';

/**
 * Updates the velocity of entities with {@link Velocity2} and {@link Acceleration2}.
 *
 * @remarks
 * Reads acceleration and adds `acceleration × deltaSeconds` to the stored
 * velocity on each axis. The built-in `Time` singleton supplies the delta.
 * A zero delta leaves velocity unchanged.
 *
 * `Kinematics2` registers this as a parallel query system. `integrateVelocity2`
 * runs afterward so movement uses the updated velocity in the same tick.
 */
export const applyAcceleration2 = query()
    .with(Velocity2, Acceleration2)
    .select(write(Velocity2), read(Acceleration2))
    .system([read(Time)], (rows, time) => {
        const { deltaSeconds } = time;
        if (deltaSeconds === 0) {
            return;
        }

        for (const [count, velocities, accelerations] of rows) {
            const { x: velocitiesX, y: velocitiesY } = velocities;
            const { x: accelerationsX, y: accelerationsY } = accelerations;

            for (let row = 0; row < count; row++) {
                velocitiesX[row] += accelerationsX[row] * deltaSeconds;
                velocitiesY[row] += accelerationsY[row] * deltaSeconds;
            }
        }
    })
    .meta({
        displayName: 'Apply 2D Acceleration',
        name: '@dark-star/kinematics2/applyAcceleration2',
        description: 'Updates 2D velocity from acceleration and the current tick delta.'
    })
    .parallel();
