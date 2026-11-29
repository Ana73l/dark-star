import { component, float32 } from '@dark-star/ecs';

export const Poison = component({
	damagePerSecond: float32,
	remaining: float32
});
