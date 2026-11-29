import { component, float32 } from '@dark-star/ecs';

export const Rotation = component({
	radians: float32,
	pitch: float32
});
