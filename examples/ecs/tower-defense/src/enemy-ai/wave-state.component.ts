import { f32, f64, singleton, u16, u32 } from '@dark-star/ecs';

/**
 * Progress through the current wave. The index selects the same wave during preparation
 * and assault. A floating-point count preserves Infinity for an endless assault.
 */
export const WaveState = singleton({
	index: u16,
	remaining: f64,
	countdown: f32,
	/** Drives the lane and creature cycles independently of how many spawns fit in a tick. */
	spawned: u32,
	/** Fractional enemies carried into the next tick at the configured rate. */
	spawnAccumulator: f64
});
