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
	EdgeScroll: 8,
	Focus: 9
} as const;

export type CameraAction = typeof CameraAction[keyof typeof CameraAction];

/**
 * Shared camera commands for the HUD, mouse and touchscreen.
 *
 * @remarks
 * Focus carries world X and Z from the minimap in x and y. Clicks and
 * hover use normalized viewport coordinates. A pan carries the
 * movement in CSS pixels and the normalized endpoint under the pointer or
 * midpoint between fingers. A pinch also supplies the previous separation
 * divided by the new separation, so spreading fingers reduces orbit distance.
 */
export const CameraInput = event({
	action: uint8,
	x: float32,
	y: float32,
	aspect: float32,
	height: float32,
	anchorX: float32,
	anchorY: float32,
	scale: float32
});
