import { component, float32 } from '@dark-star/ecs';

export const Burn = component({
    damagePerSecond: float32,
    remaining: float32
});

export const Poison = component({
    damagePerSecond: float32,
    remaining: float32
});

export const Slow = component({
	multiplier: float32,
	remaining: float32
});
