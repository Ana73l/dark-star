import { resource, type ComponentData, type DataFromSchema } from '@dark-star/ecs';
import type { OrbitCamera3 } from '@dark-star/graphics';
import { CameraProjection3 } from '@dark-star/render';

import type { CameraLayout } from '../config/battlefield';
import { DEFENSE_HEIGHT } from '../terrain/defense-terrain';

import type { CameraInput } from './camera-input.event';
import type { CameraControls } from './camera-controls.component';

type Orbit = ComponentData<typeof OrbitCamera3>;
type Controls = ComponentData<typeof CameraControls>;
type PanInput = Readonly<DataFromSchema<typeof CameraInput.schema>>;

const EDGE_SCROLL_SPEED = 850;
const PAN_SENSITIVITY = 0.00165;
const ORBIT_SENSITIVITY = 0.005;
const ZOOM_SENSITIVITY = 0.001;
const MIN_PITCH = 0.22;
const MAX_PITCH = 1.52;
const CLOSE_UP_DISTANCE = 40;
const SECTOR_DISTANCE = 135;
const CREATURE_HEIGHT = DEFENSE_HEIGHT - 1;
const OVERVIEW_HEIGHT = 2;
const MAP_FOCUS_FRACTION = 0.4;
const MIN_EYE_HEIGHT = DEFENSE_HEIGHT + 2;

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
	controls.zoom = view.zoom ?? layout.maxZoom ?? controls.maxZoom;
};

/** Reset maps without an overview to their starting bookmark. */
export const showOverview = (orbit: Orbit, controls: Controls, layout: CameraLayout): void => {
	if (!layout.overview) {
		focusSector(orbit, controls, layout, layout.initialSector);
		return;
	}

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
	orbit.targetX -= units * (cosYaw * horizontal + sinYaw * vertical);
	orbit.targetZ += units * (sinYaw * horizontal - cosYaw * vertical);
};

/** Normalize diagonal edge movement so scrolling into a corner has the same speed. */
export const scrollEdge = (orbit: Orbit, controls: Readonly<Controls>, deltaSeconds: number): void => {
	const { edgeX, edgeY } = controls;
	const speed = (EDGE_SCROLL_SPEED * deltaSeconds) / Math.max(1, Math.hypot(edgeX, edgeY));
	pan(orbit, controls, -edgeX * speed, -edgeY * speed);
};

/**
 * Compute the distance that puts every corner of the ground rectangle inside
 * the lens. The near corners need extra room because they appear larger.
 * Zoom is measured along the shorter viewport dimension, including in portrait.
 */
export const maximumZoom = (orbit: Orbit, layout: CameraLayout, fovY: number, aspect: number): number => {
	const { bounds, maxZoom } = layout;
	if (maxZoom !== undefined) {
		return maxZoom;
	}

	const halfWidth = (bounds.maxX - bounds.minX) / 2;
	const halfDepth = (bounds.maxZ - bounds.minZ) / 2;
	const sin = Math.sin(orbit.yaw);
	const cos = Math.cos(orbit.yaw);
	const slope = Math.tan(fovY / 2);
	const elevation = Math.sin(orbit.pitch);
	const tilt = Math.cos(orbit.pitch);
	let distance = 0;
	// Opposite corners have equal projected extents. Use the closer of each pair.
	for (let side = -1; side <= 1; side += 2) {
		const right = halfWidth * cos - side * halfDepth * sin;
		const back = Math.abs(halfWidth * sin + side * halfDepth * cos);
		const fit = Math.max(Math.abs(right) / aspect, back * elevation) / slope;
		distance = Math.max(distance, fit + back * tilt);
	}
	return Math.max(layout.minZoom, distance * Math.min(1, aspect));
};

/** Keep the pivot at ground level for fixed views. Free orbits lower it for a distant overview. */
const pivotHeight = (layout: CameraLayout, zoom: number, elevation: number): number => {
	if (!layout.orbit) {
		return layout.groundHeight;
	}

	const fraction = (zoom - CLOSE_UP_DISTANCE) / (SECTOR_DISTANCE - CLOSE_UP_DISTANCE);
	const target = CREATURE_HEIGHT + (OVERVIEW_HEIGHT - CREATURE_HEIGHT) * Math.min(1, Math.max(0, fraction));
	return Math.max(target, MIN_EYE_HEIGHT - elevation);
};

/**
 * Limit panning by the ground visible through the lens. Center each axis once
 * it fits. A freely rotating view can look above the horizon, so only its
 * target needs to stay inside the map.
 */
export const frameCamera = (
	orbit: Orbit,
	controls: Controls,
	layout: CameraLayout,
	fovY: number,
	aspect: number
): void => {
	// Both values start at zero for a sector that should fit on its first frame.
	const fitted = controls.zoom === controls.maxZoom;
	controls.maxZoom = maximumZoom(orbit, layout, fovY, aspect);
	controls.zoom = fitted ? controls.maxZoom : Math.max(layout.minZoom, Math.min(controls.maxZoom, controls.zoom));
	orbit.distance = controls.zoom / Math.min(1, aspect);
	const sin = Math.sin(orbit.pitch);
	orbit.targetY = pivotHeight(layout, controls.zoom, sin * orbit.distance);

	const { bounds } = layout;
	if (!layout.orbit && controls.zoom === controls.maxZoom && layout.maxZoom === undefined) {
		orbit.targetX = (bounds.minX + bounds.maxX) / 2;
		orbit.targetZ = (bounds.minZ + bounds.maxZ) / 2;
		return;
	}

	let insetX = 0;
	let insetZ = 0;
	if (!layout.orbit) {
		// The near edge of the trapezoid gives the span visible at every depth.
		const slope = Math.tan(fovY / 2);
		const depth = orbit.distance * slope / (sin + slope * Math.cos(orbit.pitch));
		const across = Math.abs(Math.cos(orbit.yaw));
		const along = Math.abs(Math.sin(orbit.yaw));
		// In portrait the ground can end before the near edge of the viewport.
		const halfDepth = (along * (bounds.maxX - bounds.minX) + across * (bounds.maxZ - bounds.minZ)) / 2;
		const width = (orbit.distance - Math.min(depth, halfDepth) * Math.cos(orbit.pitch)) * slope * aspect;
		insetX = across * width + along * depth;
		insetZ = along * width + across * depth;
	}

	orbit.targetX = clampTarget(orbit.targetX, bounds.minX, bounds.maxX, insetX);
	orbit.targetZ = clampTarget(orbit.targetZ, bounds.minZ, bounds.maxZ, insetZ);
};

const clampTarget = (value: number, min: number, max: number, inset: number): number =>
	inset * 2 >= max - min ? (min + max) / 2 : Math.max(min + inset, Math.min(max - inset, value));

/** Apply a proportional wheel step within the map's distance limits. */
export const zoom = (controls: Controls, delta: number, min: number, max: number): void => {
	const distance = controls.zoom * Math.exp(delta * ZOOM_SENSITIVITY);
	controls.zoom = Math.max(min, Math.min(max, distance));
};

/**
 * Keep a point on the ground under a drag or pinch midpoint. Intersect the
 * previous and current pointer rays in orbit space, then translate by their
 * difference. This also handles several input samples before the next render.
 */
export const dragGround = (
	orbit: Orbit,
	controls: Controls,
	layout: CameraLayout,
	fovY: number,
	input: PanInput
): void => {
	const { x, y, anchorX, anchorY, height, aspect, scale } = input;
	if (!height || !aspect) {
		pan(orbit, controls, x, y);
		return;
	}

	const previous = controls.zoom;
	if (scale > 0 && scale !== 1) {
		const limit = maximumZoom(orbit, layout, fovY, aspect);
		controls.zoom = Math.max(layout.minZoom, Math.min(limit, previous * scale));
	}

	const slope = Math.tan(fovY / 2);
	const sin = Math.sin(orbit.pitch);
	const cos = Math.cos(orbit.pitch);
	const u = anchorX * slope * aspect;
	const v = anchorY * slope;
	const units = 2 * slope / height;
	const oldU = u - x * units;
	const oldV = v + y * units;
	const oldDown = sin - oldV * cos;
	const down = sin - v * cos;
	// At shallow angles the pointer can be on the sky or very close to the horizon.
	if (Math.min(oldDown, down) < sin / 4) {
		pan(orbit, controls, x, y);
		return;
	}

	const shorter = Math.min(1, aspect);
	const oldDistance = previous / shorter;
	const distance = controls.zoom / shorter;
	const oldHeight = oldDistance * sin + pivotHeight(layout, previous, oldDistance * sin) - layout.groundHeight;
	const heightAboveGround = distance * sin + pivotHeight(layout, controls.zoom, distance * sin) - layout.groundHeight;
	const oldDepth = oldHeight / oldDown;
	const depth = heightAboveGround / down;
	const right = oldU * oldDepth - u * depth;
	const back = (oldDistance - distance) * cos - (cos + oldV * sin) * oldDepth + (cos + v * sin) * depth;
	const heading = Math.sin(orbit.yaw);
	const across = Math.cos(orbit.yaw);
	orbit.targetX += right * across + back * heading;
	orbit.targetZ += back * across - right * heading;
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
	if (point && layout.overview) {
		focusMap(orbit, controls, layout, point.x, point.z);
	}
};

/** Pan to a map coordinate without changing a close-up zoom or selecting a tower. */
export const focusMap = (
	orbit: Orbit,
	controls: Controls,
	layout: CameraLayout,
	x: number,
	z: number
): void => {
	const { bounds, overview } = layout;
	if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) {
		return;
	}

	orbit.targetX = x;
	orbit.targetZ = z;
	if (!overview) {
		controls.zoom = Math.min(controls.zoom, controls.maxZoom * MAP_FOCUS_FRACTION);
		return;
	}
	if (!isOverview(controls)) {
		return;
	}

	// A road can have multiple views, so the menu length no longer counts roads.
	let closest = Infinity;
	const { sectors } = layout;
	for (let index = 0, count = sectors.length; index < count; index++) {
		const dx = sectors[index].x - x;
		const dz = sectors[index].z - z;
		const distance = dx * dx + dz * dz;
		if (distance < closest) {
			closest = distance;
			controls.sector = index;
		}
	}
	orbit.yaw = overview.focus.yaw;
	orbit.pitch = overview.focus.pitch;
	controls.zoom = overview.focus.zoom;
};
