import type { ComponentData } from '@dark-star/ecs';
import type { OrbitCamera3 } from '@dark-star/graphics';
import type { CameraProjection3 } from '@dark-star/render';

import {
	BATTLEFIELD_DEPTH,
	BATTLEFIELD_WIDTH,
	getRoad,
	offsetRoad,
	ROAD_HALF_WIDTH
} from '../enemy-ai/path-data';
import { BUILD_CELL_SIZE, CAMPAIGN_AREA } from '../terrain/campaign-terrain';
import { DEFENSE_HEIGHT } from '../terrain/defense-terrain';

import type { CameraControls } from './camera-controls.component';

export const isOverview = (distance: number, stress: boolean): boolean =>
	distance > (stress ? 1400 : 760);
const CAMPAIGN_CENTER_X = (CAMPAIGN_AREA.column + CAMPAIGN_AREA.columns / 2) * BUILD_CELL_SIZE;
const CAMPAIGN_CENTER_Z = -(CAMPAIGN_AREA.row + CAMPAIGN_AREA.rows / 2) * BUILD_CELL_SIZE;
const EDGE_SCROLL_SPEED = 850;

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

/** Game-specific sector selection, zoom limits and motion across the battlefield. */
export class Camera {
	public constructor(
		private readonly orbit: ComponentData<typeof OrbitCamera3>,
		private readonly controls: ComponentData<typeof CameraControls>
	) {}

	public focusSector(sector: number, stress: boolean): void {
		this.controls.sector = sector;
		if (!stress) {
			this.#focus(CAMPAIGN_CENTER_X, CAMPAIGN_CENTER_Z, 650);
			this.orbit.yaw = 0;
			this.orbit.pitch = 1.24;
			return;
		}

		const flank = offsetRoad(getRoad(sector), 12 - ROAD_HALF_WIDTH);
		const first = 3;
		const x = flank[first].x + (flank[first + 1].x - flank[first].x) * 0.23;
		const z = flank[first].z + (flank[first + 1].z - flank[first].z) * 0.23;
		this.#focus(x, z);
	}

	public overview(stress: boolean): void {
		this.orbit.targetX = stress ? BATTLEFIELD_WIDTH / 2 : CAMPAIGN_CENTER_X;
		this.orbit.targetZ = stress ? -BATTLEFIELD_DEPTH / 2 : CAMPAIGN_CENTER_Z;
		this.orbit.yaw = 0;
		this.orbit.pitch = 1.52;
		this.controls.zoom = stress ? 4000 : 860;
	}

	public rotate(horizontal: number, vertical: number): void {
		this.orbit.yaw -= horizontal * 0.005;
		this.orbit.pitch = Math.max(0.64, Math.min(1.52, this.orbit.pitch + vertical * 0.005));
	}

	public pan(horizontal: number, vertical: number): void {
		const units = this.controls.zoom * 0.00165;
		const sinYaw = Math.sin(this.orbit.yaw);
		const cosYaw = Math.cos(this.orbit.yaw);
		this.orbit.targetX = Math.max(
			0,
			Math.min(
				BATTLEFIELD_WIDTH,
				this.orbit.targetX - units * (cosYaw * horizontal + sinYaw * vertical)
			)
		);
		this.orbit.targetZ = Math.max(
			-BATTLEFIELD_DEPTH,
			Math.min(
				0,
				this.orbit.targetZ + units * (sinYaw * horizontal - cosYaw * vertical)
			)
		);
	}

	/**
	 * Moves the view toward an active screen edge in camera-relative coordinates.
	 *
	 * @param horizontal - Edge strength, positive to the right.
	 * @param vertical - Edge strength, positive toward the bottom.
	 * @param deltaSeconds - Elapsed simulation time for the camera update.
	 */
	public scrollEdge(horizontal: number, vertical: number, deltaSeconds: number): void {
		const speed =
			(EDGE_SCROLL_SPEED * deltaSeconds) / Math.max(1, Math.hypot(horizontal, vertical));
		this.pan(-horizontal * speed, -vertical * speed);
	}

	public zoom(delta: number): void {
		this.controls.zoom = Math.max(
			20,
			Math.min(6700, this.controls.zoom * Math.exp(delta * 0.001))
		);
	}

	/**
	 * Moves from an overview to a ground point under the pointer.
	 *
	 * @param view - Projection of the displayed battlefield.
	 * @param screenX - Pointer X in normalized clip coordinates.
	 * @param screenY - Pointer Y in normalized clip coordinates.
	 * @param stress - Whether to pick against the full stress battlefield.
	 * @returns The focused ground Z coordinate, or undefined outside the map.
	 */
	public focusGround(
		view: CameraProjection3,
		screenX: number,
		screenY: number,
		stress: boolean
	): number | undefined {
		const point = pointAtElevation(view, screenX, screenY, stress ? 0 : DEFENSE_HEIGHT);
		if (
			!point ||
			point.x < 0 ||
			point.x >= BATTLEFIELD_WIDTH ||
			point.z > 0 ||
			point.z <= -BATTLEFIELD_DEPTH
		) {
			return;
		}

		this.#focus(point.x, point.z);
		return point.z;
	}

	#focus(x: number, z: number, distance = 188): void {
		this.orbit.targetX = x;
		this.orbit.targetZ = z;
		this.orbit.yaw = Math.PI / 2 - 1.34;
		this.orbit.pitch = 0.96;
		this.controls.zoom = distance;
	}
}
