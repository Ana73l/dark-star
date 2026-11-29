import { event, float32, uint8 } from '@dark-star/ecs';

export const CameraAction = {
	Orbit: 0,
	Pan: 1,
	Zoom: 2,
	Sector: 3,
	Overview: 4,
	Click: 5,
	Hover: 6,
	Leave: 7,
	EdgeScroll: 8
} as const;

/** View controls, with normalized coordinates for pointer samples and edge-scroll direction. */
export const CameraInput = event({ action: uint8, x: float32, y: float32, aspect: float32, height: float32 });
