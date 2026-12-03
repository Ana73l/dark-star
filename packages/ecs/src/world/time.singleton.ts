import { singleton } from '@dark-star/entities';
import { f64 } from '@dark-star/schema';

/**
 * Built-in simulation clock. Pass `read(Time)` to a system to access it.
 *
 * @remarks
 * All fields start at zero. Before each tick runs, the world stores the supplied
 * delta in `deltaSeconds`, adds it to `elapsedSeconds`, and increments `tick`.
 * Calling `world.tick()` without a delta advances the tick count by one.
 */
export const Time = singleton({
    deltaSeconds: f64,
    elapsedSeconds: f64,
    tick: f64
}).meta({
    displayName: 'Time',
    name: '@dark-star/ecs/Time',
    description: 'Tracks the current tick delta, total elapsed simulation time, and tick count.'
});
