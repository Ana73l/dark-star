import { BATTLEFIELD_HEIGHT, BATTLEFIELD_WIDTH, getRoad, offsetRoad, ROAD_HALF_WIDTH } from '../enemy-ai/path-data';
import { BUILD_CELL_SIZE, CAMPAIGN_AREA } from '../terrain/campaign-terrain';
import { DEFENSE_HEIGHT } from '../terrain/defense-terrain';

export const isOverview = (distance: number, stress: boolean): boolean => distance > (stress ? 1400 : 760);
const CAMPAIGN_CENTER_X = (CAMPAIGN_AREA.column + CAMPAIGN_AREA.columns / 2) * BUILD_CELL_SIZE;
const CAMPAIGN_CENTER_Y = (CAMPAIGN_AREA.row + CAMPAIGN_AREA.rows / 2) * BUILD_CELL_SIZE;
const EDGE_SCROLL_SPEED = 850;

export type OrbitState = {
	centerX: number;
	centerY: number;
	yaw: number;
	pitch: number;
	distance: number;
	sector: number;
};

export const INITIAL_ORBIT: Readonly<OrbitState> = {
	centerX: 0,
	centerY: 0,
	yaw: -1.34,
	pitch: 0.96,
	distance: 188,
	sector: 3
};

export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

/**
 * Orbit camera with ground-plane panning and projection for click picking.
 */
export class Camera {
	public perspective = 1 / Math.tan(Math.PI / 7);
	public readonly bounds: Bounds = { minX: 0, minY: 0, maxX: BATTLEFIELD_WIDTH, maxY: BATTLEFIELD_HEIGHT };
	public readonly eye = new Float32Array(3);
	public readonly right = new Float32Array(3);
	public readonly up = new Float32Array(3);
	public readonly forward = new Float32Array(3);
	#aspect = 1;

	constructor(public state: OrbitState) {}

	public get distance(): number {
		return this.state.distance;
	}

	public focusSector(sector: number, stress: boolean): void {
		this.state.sector = sector;
		if (!stress) {
			this.#focus(CAMPAIGN_CENTER_X, CAMPAIGN_CENTER_Y, 650);
			this.state.yaw = -Math.PI / 2;
			this.state.pitch = 1.24;
			return;
		}

		const flank = offsetRoad(getRoad(sector), 12 - ROAD_HALF_WIDTH);
		const first = 3;
		const x = flank[first].x + (flank[first + 1].x - flank[first].x) * 0.23;
		const y = flank[first].y + (flank[first + 1].y - flank[first].y) * 0.23;
		this.#focus(x, y);
	}

	public overview(stress: boolean): void {
		this.state.centerX = stress ? BATTLEFIELD_WIDTH / 2 : CAMPAIGN_CENTER_X;
		this.state.centerY = stress ? BATTLEFIELD_HEIGHT / 2 : CAMPAIGN_CENTER_Y;
		this.state.yaw = -Math.PI / 2;
		this.state.pitch = 1.52;
		this.state.distance = stress ? 4000 : 860;
	}

	public orbit(horizontal: number, vertical: number): void {
		this.state.yaw -= horizontal * 0.005;
		this.state.pitch = Math.max(0.64, Math.min(1.52, this.state.pitch + vertical * 0.005));
	}

	public pan(horizontal: number, vertical: number): void {
		const units = this.distance * 0.00165;
		const sinYaw = Math.sin(this.state.yaw);
		const cosYaw = Math.cos(this.state.yaw);
		this.state.centerX = Math.max(
			0,
			Math.min(BATTLEFIELD_WIDTH, this.state.centerX + units * (sinYaw * horizontal - cosYaw * vertical))
		);
		this.state.centerY = Math.max(
			0,
			Math.min(BATTLEFIELD_HEIGHT, this.state.centerY - units * (cosYaw * horizontal + sinYaw * vertical))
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
		const speed = EDGE_SCROLL_SPEED * deltaSeconds / Math.max(1, Math.hypot(horizontal, vertical));
		this.pan(-horizontal * speed, -vertical * speed);
	}

	public zoom(delta: number): void {
		this.state.distance = Math.max(20, Math.min(6700, this.distance * Math.exp(delta * 0.001)));
	}

	/**
	 * Moves from an overview to a ground point under the pointer.
	 *
	 * @param screenX - Pointer X in normalized clip coordinates.
	 * @param screenY - Pointer Y in normalized clip coordinates.
	 * @param stress - Whether to pick against the full stress battlefield.
	 * @returns The focused ground Y coordinate, or undefined outside the map.
	 */
	public focusGround(screenX: number, screenY: number, stress: boolean): number | undefined {
		const point = this.pointAtElevation(screenX, screenY, stress ? 0 : DEFENSE_HEIGHT);
		if (!point || point.x < 0 || point.x >= BATTLEFIELD_WIDTH || point.y < 0 || point.y >= BATTLEFIELD_HEIGHT) {
			return;
		}

		this.#focus(point.x, point.y);
		return point.y;
	}

	/**
	 * Intersects a pointer ray with a horizontal plane in front of the camera.
	 *
	 * @param screenX - Pointer X in normalized clip coordinates.
	 * @param screenY - Pointer Y in normalized clip coordinates.
	 * @param elevation - World height of the plane.
	 * @returns The world position on the plane, if it lies in front of the camera.
	 */
	public pointAtElevation(screenX: number, screenY: number, elevation: number): { x: number; y: number } | undefined {
		const horizontal = (screenX * this.#aspect) / this.perspective;
		const vertical = screenY / this.perspective;
		const depth = (elevation - this.eye[2]) / (this.forward[2] + this.up[2] * vertical);
		if (depth <= 0 || !Number.isFinite(depth)) {
			return;
		}

		return {
			x: this.eye[0] + depth * (this.forward[0] + this.right[0] * horizontal + this.up[0] * vertical),
			y: this.eye[1] + depth * (this.forward[1] + this.right[1] * horizontal + this.up[1] * vertical)
		};
	}

	/**
	 * Updates the camera basis and a conservative ground-space view for actor culling.
	 *
	 * @param aspect - Drawing-buffer width divided by its height.
	 */
	public update(aspect: number): void {
		this.#aspect = aspect;
		const cosYaw = Math.cos(this.state.yaw);
		const sinYaw = Math.sin(this.state.yaw);
		const cosPitch = Math.cos(this.state.pitch);
		const sinPitch = Math.sin(this.state.pitch);
		const x = cosYaw * cosPitch;
		const y = sinYaw * cosPitch;
		const distance = this.distance / Math.min(1, aspect);
		this.eye[0] = this.state.centerX + x * distance;
		this.eye[1] = this.state.centerY + y * distance;
		this.eye[2] = Math.max(DEFENSE_HEIGHT + 6, 2 + sinPitch * distance);
		this.right[0] = -sinYaw;
		this.right[1] = cosYaw;
		this.up[0] = -cosYaw * sinPitch;
		this.up[1] = -sinYaw * sinPitch;
		this.up[2] = cosPitch;
		this.forward[0] = -x;
		this.forward[1] = -y;
		this.forward[2] = -sinPitch;

		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (let vertical = -1; vertical <= 1; vertical += 2) {
			const screenY = vertical / this.perspective;
			const rayZ = this.forward[2] + this.up[2] * screenY;
			for (let horizontal = -1; horizontal <= 1; horizontal += 2) {
				const screenX = (horizontal * aspect) / this.perspective;
				const rayX = this.forward[0] + this.right[0] * screenX + this.up[0] * screenY;
				const rayY = this.forward[1] + this.right[1] * screenX + this.up[1] * screenY;
				for (let height = 0; height <= 48; height += 48) {
					const travel = (height - this.eye[2]) / rayZ;
					const groundX = this.eye[0] + rayX * travel;
					const groundY = this.eye[1] + rayY * travel;
					minX = Math.min(minX, groundX);
					minY = Math.min(minY, groundY);
					maxX = Math.max(maxX, groundX);
					maxY = Math.max(maxY, groundY);
				}
			}
		}
		this.bounds.minX = minX - 10;
		this.bounds.minY = minY - 10;
		this.bounds.maxX = maxX + 10;
		this.bounds.maxY = maxY + 10;
	}

	/**
	 * Measures an actor's projected distance to a pointer in CSS pixels.
	 *
	 * @param x - Actor X coordinate.
	 * @param y - Actor Y coordinate.
	 * @param z - Actor elevation.
	 * @param screenX - Pointer X in normalized clip coordinates.
	 * @param screenY - Pointer Y in normalized clip coordinates.
	 * @param height - Canvas height in CSS pixels.
	 * @returns Squared pixel distance to the actor center.
	 */
	public distanceToPointer(
		x: number,
		y: number,
		z: number,
		screenX: number,
		screenY: number,
		height: number
	): number {
		const dx = x - this.eye[0];
		const dy = y - this.eye[1];
		const dz = z - this.eye[2];
		const depth = dx * this.forward[0] + dy * this.forward[1] + dz * this.forward[2];
		if (depth <= 0) {
			return Infinity;
		}
		const scale = this.perspective / depth;
		const projectedX = ((dx * this.right[0] + dy * this.right[1]) * scale) / this.#aspect;
		const projectedY = (dx * this.up[0] + dy * this.up[1] + dz * this.up[2]) * scale;
		const pixels = height / 2;

		return ((projectedX - screenX) * pixels * this.#aspect) ** 2 + ((projectedY - screenY) * pixels) ** 2;
	}

	#focus(x: number, y: number, distance = 188): void {
		this.state.centerX = x;
		this.state.centerY = y;
		this.state.yaw = -1.34;
		this.state.pitch = 0.96;
		this.state.distance = distance;
	}
}
