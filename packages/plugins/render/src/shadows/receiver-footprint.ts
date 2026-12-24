import { ViewUniformOffset } from '../graphics/frame';
import type { CameraView } from '../scene/camera-view';

const AXES = 8;
const STRIDE = 5;
const directions = Array.from({ length: AXES }, (_, index) => {
	const angle = (index * Math.PI) / AXES;
	return { cos: Math.cos(angle), sin: Math.sin(angle) };
});

// The outermost tap of a 5 × 5 filter can reach three texels on both axes
// after bilinear filtering. Round the diagonal up and allow one texel of motion.
const FILTER_MARGIN = 5;
const REUSE_MARGIN = 1;

/**
 * Bounds the camera slice as seen from the directional light.
 *
 * A shadow travels parallel to the light, so both the caster and receiver
 * project onto the same point in the shadow map. Testing intervals in that
 * plane keeps off-screen casters while rejecting the unused corners of the
 * square map. All distances below are in world units.
 */
export class ReceiverFootprint {
	readonly #bounds = new Float64Array(AXES * STRIDE);

	/**
	 * Project the near and far rectangles onto eight in-plane axes. Reuse an
	 * interval only while its padding still covers receiver motion and bias.
	 * A camera rotation can change these bounds even with a stationary map.
	 */
	public update(
		camera: CameraView,
		matrix: Float32Array,
		near: number,
		far: number,
		radius: number,
		texel: number,
		normalBias: number,
		reset: boolean
	): boolean {
		const { Eye, Ray } = ViewUniformOffset;
		const { view, projection, lodProjection } = camera;
		const basis = lodProjection.view;
		const bounds = this.#bounds;
		const slack = texel * REUSE_MARGIN;
		const margin = Math.abs(normalBias) + texel * FILTER_MARGIN + slack;
		let changed = reset;

		for (let i = 0; i < AXES; i++) {
			const { cos, sin } = directions[i];
			const x = (matrix[0] * cos + matrix[1] * sin) * radius;
			const y = (matrix[4] * cos + matrix[5] * sin) * radius;
			const z = (matrix[8] * cos + matrix[9] * sin) * radius;
			const eye = x * view[Eye] + y * view[Eye + 1] + z * view[Eye + 2];
			const forward = x * view[Ray] + y * view[Ray + 1] + z * view[Ray + 2];
			const extent =
				Math.abs((x * basis[0] + y * basis[4] + z * basis[8]) / projection[0]) +
				Math.abs((x * basis[1] + y * basis[5] + z * basis[9]) / projection[5]);
			const front = lodProjection.perspective ? near * extent : extent;
			const back = lodProjection.perspective ? far * extent : extent;
			const min = eye + Math.min(forward * near - front, forward * far - back) - margin;
			const max = eye + Math.max(forward * near + front, forward * far + back) + margin;
			const offset = i * STRIDE;
			if (
				reset ||
				Math.abs(bounds[offset + 3] - min) > slack ||
				Math.abs(bounds[offset + 4] - max) > slack
			) {
				bounds[offset] = x;
				bounds[offset + 1] = y;
				bounds[offset + 2] = z;
				bounds[offset + 3] = min;
				bounds[offset + 4] = max;
				changed = true;
			}
		}

		return changed;
	}

	/** Reject only spheres separated from the receiver footprint on at least one axis. */
	public intersects(x: number, y: number, z: number, radius: number): boolean {
		const bounds = this.#bounds;
		for (let i = 0; i < bounds.length; i += STRIDE) {
			const center = x * bounds[i] + y * bounds[i + 1] + z * bounds[i + 2];
			if (center + radius < bounds[i + 3] || center - radius > bounds[i + 4]) {
				return false;
			}
		}

		return true;
	}
}
