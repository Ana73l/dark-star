import { component, float32 } from '@dark-star/ecs';

export const MoveSpeed = component({
	value: float32
});

export const Movement = component({
	x: float32,
	y: float32,
	z: float32
});
