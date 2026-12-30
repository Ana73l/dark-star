import { resource, type ComponentData } from '@dark-star/ecs';
import type { OrbitCamera3 } from '@dark-star/graphics';
import { CameraProjection3 } from '@dark-star/render';

import type { CameraLayout } from '../config/battlefield';
import { BATTLEFIELD_DEPTH, BATTLEFIELD_WIDTH } from '../enemy-ai/path-data';

import type { CameraControls } from './camera-controls.component';

type Orbit = ComponentData<typeof OrbitCamera3>;
type Controls = ComponentData<typeof CameraControls>;

const EDGE_SCROLL_SPEED = 850;
const PAN_SENSITIVITY = 0.00165;
const ORBIT_SENSITIVITY = 0.005;
const ZOOM_SENSITIVITY = 0.001;
const MIN_PITCH = 0.22;
const MAX_PITCH = 1.52;
const MIN_ZOOM = 12;
const MAX_ZOOM = 6700;

/** Camera and build controls reuse the same projection scratch space within one world. */
export const CameraPicking = resource(() => new CameraProjection3(), { mainThreadOnly: true });

export const isOverview = (controls: Readonly<Controls>): boolean =>
	controls.zoom > controls.overviewThreshold;

/** Find the ground under a pointer in the last displayed camera view. */
export const pointAtElevation = (
	view: CameraProjection3,
	x: number,
	y: number,
	elevation: number
) => {
	const ray = view.ray(x, y);
	const distance = (elevation - ray.originY) / ray.directionY;
	if (!Number.isFinite(distance) || distance < 0 || distance > ray.maxDistance) {
		return;
	}

	return {
		x: ray.originX + ray.directionX * distance,
		z: ray.originZ + ray.directionZ * distance
	};
};

/** Restore a sector's saved orbit and remember which sector to return to from overview. */
export const focusSector = (
	orbit: Orbit,
	controls: Controls,
	layout: CameraLayout,
	sector: number
): void => {
	const view = layout.sectors[sector];
	if (!view) {
		return;
	}

	controls.sector = sector;
	orbit.targetX = view.x;
	orbit.targetZ = view.z;
	orbit.yaw = view.yaw;
	orbit.pitch = view.pitch;
	controls.zoom = view.zoom;
};

/** Frame the whole map without changing the selected sector. */
export const showOverview = (orbit: Orbit, controls: Controls, layout: CameraLayout): void => {
	const { x, z, zoom } = layout.overview;
	orbit.targetX = x;
	orbit.targetZ = z;
	orbit.yaw = 0;
	orbit.pitch = MAX_PITCH;
	controls.zoom = zoom;
};

/** Orbit around the current target while keeping the camera above the ground. */
export const rotate = (orbit: Orbit, horizontal: number, vertical: number): void => {
	orbit.yaw -= horizontal * ORBIT_SENSITIVITY;
	orbit.pitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, orbit.pitch + vertical * ORBIT_SENSITIVITY));
};

/** Translate a screen-space drag into movement on the battlefield's XZ plane. */
export const pan = (
	orbit: Orbit,
	controls: Readonly<Controls>,
	horizontal: number,
	vertical: number
): void => {
	const units = controls.zoom * PAN_SENSITIVITY;
	const sinYaw = Math.sin(orbit.yaw);
	const cosYaw = Math.cos(orbit.yaw);
	const x = orbit.targetX - units * (cosYaw * horizontal + sinYaw * vertical);
	const z = orbit.targetZ + units * (sinYaw * horizontal - cosYaw * vertical);

	orbit.targetX = Math.max(0, Math.min(BATTLEFIELD_WIDTH, x));
	orbit.targetZ = Math.max(-BATTLEFIELD_DEPTH, Math.min(0, z));
};

/** Normalize diagonal edge movement so scrolling into a corner has the same speed. */
export const scrollEdge = (orbit: Orbit, controls: Readonly<Controls>, deltaSeconds: number): void => {
	const { edgeX, edgeY } = controls;
	const speed = (EDGE_SCROLL_SPEED * deltaSeconds) / Math.max(1, Math.hypot(edgeX, edgeY));
	pan(orbit, controls, -edgeX * speed, -edgeY * speed);
};

/** Apply wheel input proportionally to the current orbit distance. */
export const zoom = (controls: Controls, delta: number): void => {
	const distance = controls.zoom * Math.exp(delta * ZOOM_SENSITIVITY);
	controls.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, distance));
};

/** Leave overview at the point where the pointer ray intersects the battlefield. */
export const focusGround = (
	orbit: Orbit,
	controls: Controls,
	layout: CameraLayout,
	view: CameraProjection3,
	screenX: number,
	screenY: number
): void => {
	const point = pointAtElevation(view, screenX, screenY, layout.groundHeight);
	if (
		!point ||
		point.x < 0 ||
		point.x >= BATTLEFIELD_WIDTH ||
		point.z > 0 ||
		point.z <= -BATTLEFIELD_DEPTH
	) {
		return;
	}

	// A road can have multiple views, so the menu length no longer counts roads.
	let closest = Infinity;
	const { sectors } = layout;
	for (let index = 0, count = sectors.length; index < count; index++) {
		const dx = sectors[index].x - point.x;
		const dz = sectors[index].z - point.z;
		const distance = dx * dx + dz * dz;
		if (distance < closest) {
			closest = distance;
			controls.sector = index;
		}
	}
	orbit.targetX = point.x;
	orbit.targetZ = point.z;
	orbit.yaw = Math.PI / 2 - 1.34;
	orbit.pitch = 0.96;
	controls.zoom = 188;
};
