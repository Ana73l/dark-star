import { Time, query, read, write } from '@dark-star/ecs';

import { Acceleration3 } from './acceleration3.component';
import { Velocity3 } from './velocity3.component';

/**
 * Updates the velocity of every entity with {@link Velocity3} and {@link Acceleration3}.
 *
 * @remarks
 * For each axis, the system reads acceleration and adds `acceleration × deltaSeconds`
 * to velocity. The delta comes from the built-in `Time` singleton. A zero delta
 * skips the update.
 *
 * `Kinematics3` registers this for parallel execution over query batches.
 * `integrateVelocity3` uses the updated velocity to move entities in the same tick.
 */
export const applyAcceleration3 = query()
    .with(Velocity3, Acceleration3)
    .select(write(Velocity3), read(Acceleration3))
    .system([read(Time)], (rows, time) => {
        const { deltaSeconds } = time;
        if (deltaSeconds === 0) {
            return;
        }

        for (const [count, velocities, accelerations] of rows) {
            const { x: velocitiesX, y: velocitiesY, z: velocitiesZ } = velocities;
            const { x: accelerationsX, y: accelerationsY, z: accelerationsZ } = accelerations;

            for (let row = 0; row < count; row++) {
                velocitiesX[row] += accelerationsX[row] * deltaSeconds;
                velocitiesY[row] += accelerationsY[row] * deltaSeconds;
                velocitiesZ[row] += accelerationsZ[row] * deltaSeconds;
            }
        }
    })
    .meta({
        displayName: 'Apply 3D Acceleration',
        name: '@dark-star/kinematics3/applyAcceleration3',
        description: 'Updates 3D velocity from acceleration and the current tick delta.'
    })
    .parallel();
