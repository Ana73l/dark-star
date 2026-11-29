import { component, float32 } from '@dark-star/ecs';

export const Slow = component({
	multiplier: float32,
	remaining: float32
});
