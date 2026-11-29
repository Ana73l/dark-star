import { component, float32, singleton, tag, uint16, uint32 } from '@dark-star/ecs';

export const PathId = component({ value: uint16 });
export const PathProgress = component({ value: float32 });
export const ReachedGoal = tag();
export const WaypointIndex = component({ value: uint16 });

export const WaveConfig = singleton({
	waveId: uint16,
	initialEnemies: uint32,
	remaining: uint32,
	countdown: float32,
	nextPath: uint16,
	spawnRate: float32,
	spawnAccumulator: float32
});
