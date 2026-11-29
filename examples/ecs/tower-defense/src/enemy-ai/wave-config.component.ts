import { float32, singleton, uint16, uint32 } from '@dark-star/ecs';

export const WaveConfig = singleton({
	waveId: uint16,
	initialEnemies: uint32,
	remaining: uint32,
	countdown: float32,
	nextPath: uint16,
	spawnRate: float32,
	spawnAccumulator: float32
});
