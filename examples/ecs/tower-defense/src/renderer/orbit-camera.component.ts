import { component, float32, uint8 } from '@dark-star/ecs';

export const OrbitCamera = component({
	centerX: float32,
	centerY: float32,
	yaw: float32,
	pitch: float32,
	distance: float32,
	sector: uint8,
	edgeX: float32,
	edgeY: float32
});
