import { assert, type ComponentData } from '@dark-star/ecs';
import type { OrthographicCamera3, PerspectiveCamera3 } from '@dark-star/graphics';
import type { Ray3 } from '@dark-star/spatial';
import type { Position3, Rotation3 } from '@dark-star/transforms3';

import { compose, identity, orthographic, perspective } from '../matrix';

type Lens = ComponentData<typeof PerspectiveCamera3> | ComponentData<typeof OrthographicCamera3>;

/**
 * Converts between a camera's viewport and world space without a graphics device.
 *
 * @remarks
 * Call {@link CameraProjection3.set} once per camera before testing points or
 * casting rays. Coordinates are relative to that viewport. The center is (0, 0)
 * and the top-right corner is (1, 1). The camera looks along its local negative Z.
 * The helper copies values from ECS views and reuses its result objects.
 */
export class CameraProjection3 {
	readonly #camera = identity();
	readonly #projection = identity();
	readonly #point = { x: 0, y: 0, depth: 0 };
	readonly #ray: Ray3 = {
		originX: 0,
		originY: 0,
		originZ: 0,
		directionX: 0,
		directionY: 0,
		directionZ: 0,
		maxDistance: 0
	};

	#near = 0;
	#far = 0;
	#perspective = false;

	/**
	 * Snapshots the same pose and lens used for drawing the view.
	 *
	 * @param position - World-space camera origin.
	 * @param rotation - Unit quaternion mapping camera axes into world space.
	 * @param lens - Perspective or orthographic projection component.
	 * @param aspect - Viewport width divided by viewport height.
	 * @returns This projection, ready for any number of point or ray queries.
	 */
	public set(
		position: Readonly<ComponentData<typeof Position3>>,
		rotation: Readonly<ComponentData<typeof Rotation3>>,
		lens: Readonly<Lens>,
		aspect: number
	): this {
		assert(aspect > 0 && Number.isFinite(aspect), 'Invalid camera aspect ratio');
		const { near, far } = lens;
		if ('fovY' in lens) {
			perspective(this.#projection, aspect, lens.fovY, near, far);
			this.#perspective = true;
		} else {
			orthographic(this.#projection, aspect, lens.height, near, far);
			this.#perspective = false;
		}

		compose(
			this.#camera,
			position.x,
			position.y,
			position.z,
			rotation.x,
			rotation.y,
			rotation.z,
			rotation.w
		);
		this.#near = near;
		this.#far = far;
		return this;
	}

	/**
	 * Casts through a viewport point from the near plane to the far plane.
	 * Perspective rays diverge, while orthographic rays have parallel directions.
	 *
	 * @param x - Horizontal viewport coordinate, from -1 on the left to 1 on the right.
	 * @param y - Vertical viewport coordinate, from -1 at the bottom to 1 at the top.
	 * @returns A normalized spatial query ray, overwritten by the next ray call.
	 */
	public ray(x: number, y: number): Ray3 {
		assert(this.#far > this.#near, 'Set the camera projection before casting a ray');
		const m = this.#camera;
		const ray = this.#ray;
		const u = x / this.#projection[0];
		const v = y / this.#projection[5];
		const dx = u * m[0] + v * m[4];
		const dy = u * m[1] + v * m[5];
		const dz = u * m[2] + v * m[6];
		const scale = this.#perspective ? this.#near : 1;
		ray.originX = m[12] + scale * dx - this.#near * m[8];
		ray.originY = m[13] + scale * dy - this.#near * m[9];
		ray.originZ = m[14] + scale * dz - this.#near * m[10];

		const vx = (this.#perspective ? dx : 0) - m[8];
		const vy = (this.#perspective ? dy : 0) - m[9];
		const vz = (this.#perspective ? dz : 0) - m[10];
		const length = Math.sqrt(vx * vx + vy * vy + vz * vz);
		ray.directionX = vx / length;
		ray.directionY = vy / length;
		ray.directionZ = vz / length;
		ray.maxDistance = (this.#far - this.#near) * length;
		return ray;
	}

	/**
	 * Projects a world point into viewport coordinates. Values outside [-1, 1]
	 * indicate points beyond an edge and remain useful for off-screen indicators.
	 *
	 * @returns Viewport coordinates and forward depth in world units, or undefined
	 * outside the clipping depth range. The next projection reuses the result.
	 */
	public project(x: number, y: number, z: number) {
		assert(this.#far > this.#near, 'Set the camera projection before projecting a point');
		const m = this.#camera;
		const dx = x - m[12];
		const dy = y - m[13];
		const dz = z - m[14];
		const depth = -(dx * m[8] + dy * m[9] + dz * m[10]);
		if (depth < this.#near || depth > this.#far) {
			return;
		}

		const scale = this.#perspective ? 1 / depth : 1;
		const point = this.#point;
		point.x = (dx * m[0] + dy * m[1] + dz * m[2]) * this.#projection[0] * scale;
		point.y = (dx * m[4] + dy * m[5] + dz * m[6]) * this.#projection[5] * scale;
		point.depth = depth;
		return point;
	}
}
