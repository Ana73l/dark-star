import { component, f32, u8 } from '@dark-star/ecs';

/** Battlefield controls. Zoom is the orbit distance before portrait framing. */
export const CameraControls = component({
	zoom: f32,
	/** Previous framing limit. Stay at full view across viewport changes until the player zooms in. */
	maxZoom: f32,
	overviewThreshold: f32,
	sector: u8,
	edgeX: f32,
	edgeY: f32
});
