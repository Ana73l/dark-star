import type { SkyImage } from '../loaders/sky';
import { compose, identity, multiply, type Matrix } from '../matrix';

type Rotation = { x: number; y: number; z: number; w: number };

const SKY_FLOATS = 12;

/**
 * @internal
 *
 * Three packed vec4s describe the ray through the center of the viewport
 * and its horizontal and vertical offsets at the edges. The fourth lanes
 * carry brightness and opacity. Both graphics backends use this layout.
 */
export class SkyLayer {
	public readonly data = new Float32Array(SKY_FLOATS);
	public image?: SkyImage;
	public revision = 0;
}

/**
 * @internal
 *
 * Collects skies in priority order for a single camera. The backend draws
 * them in reverse, so each region covers its share of the background below.
 * An opaque layer ends collection even if other effects still need blending.
 */
export class ViewSky {
	public readonly layers: SkyLayer[] = [];
	public count = 0;
	public complete = false;

	readonly #camera: Matrix;
	readonly #projection: Matrix;
	readonly #inverse = identity();
	readonly #basis = identity();
	readonly #uniforms = this.#basis.subarray(0, SKY_FLOATS);

	public constructor(camera: Matrix, projection: Matrix) {
		this.#camera = camera;
		this.#projection = projection;
	}

	/** Partial coverage requires the lower layers or clear color for compositing. */
	public get blended(): boolean {
		return this.count > 1 || (this.count === 1 && !this.complete);
	}

	/** Keep the uniform storage while dropping references to last frame's assets. */
	public reset(): void {
		for (let i = 0; i < this.count; i++) {
			this.layers[i].image = undefined;
		}

		this.count = 0;
		this.complete = false;
	}

	/** Transform the camera axes into sky space without applying camera translation. */
	public add(image: SkyImage, intensity: number, weight: number, rotation?: Rotation): void {
		const layer = (this.layers[this.count++] ??= new SkyLayer());
		const basis = this.#basis;
		const projection = this.#projection;
		if (rotation) {
			const { x, y, z, w } = rotation;
			const length = Math.hypot(x, y, z, w) || 1;
			compose(this.#inverse, 0, 0, 0, -x / length, -y / length, -z / length, w / length);
			multiply(basis, this.#inverse, this.#camera);
		} else {
			basis.set(this.#camera);
		}

		// All rays through an orthographic camera are parallel.
		const horizontal = projection[15] === 0 ? 1 / projection[0] : 0;
		const vertical = projection[15] === 0 ? 1 / projection[5] : 0;
		for (let axis = 0; axis < 3; axis++) {
			basis[axis] *= horizontal;
			basis[axis + 4] *= vertical;
			basis[axis + 8] *= -1;
		}
		basis[3] = Math.max(0, intensity);
		basis[7] = weight;

		layer.image = image;
		this.complete = weight === 1;
		for (let i = 0; i < SKY_FLOATS; i++) {
			if (layer.data[i] !== basis[i]) {
				layer.data.set(this.#uniforms);
				layer.revision++;

				break;
			}
		}
	}
}
