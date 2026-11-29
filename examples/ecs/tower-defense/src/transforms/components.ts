import { component, float32 } from '@dark-star/ecs';

export const Position = component({
	x: float32,
	y: float32,
	z: float32
});

export const Rotation = component({
	radians: float32,
	pitch: float32
});

export const Scale = component({
	x: float32,
	y: float32
});

export const Velocity = component({
	x: float32,
	y: float32,
	z: float32
});
