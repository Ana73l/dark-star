import { ViewUniformOffset } from '../graphics/frame';
import type { Bounds3 } from '../model';
import type { CameraView } from '../scene/camera-view';
import type { MeshPage } from '../scene/mesh-pages';
import { boxSupport } from '../scene/mesh-visibility';

const AXES = 8;
const STRIDE = 5;
const directions = Array.from({ length: AXES }, (_, index) => {
	const angle = (index * Math.PI) / AXES;
	return { cos: Math.cos(angle), sin: Math.sin(angle) };
});

const REUSE_MARGIN = 1;
const RIGHT = 0;
const UP = (AXES / 2) * STRIDE;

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
	 * Test the two axes of a retained shadow map in light-space world units.
	 * The intervals already include receiver bias, filter taps and sub-texel
	 * motion. Keeping their full extent inside the map prevents a visible edge
	 * when a camera approaches the limit of a cached projection.
	 */
	public fits(radius: number, offsetX: number, offsetY: number): boolean {
		const bounds = this.#bounds;

		return bounds[RIGHT + 3] >= (-1 - offsetX) * radius &&
			bounds[RIGHT + 4] <= (1 - offsetX) * radius &&
			bounds[UP + 3] >= (-1 - offsetY) * radius &&
			bounds[UP + 4] <= (1 - offsetY) * radius;
	}

	/**
	 * Extend the region already drawn into a static depth map.
	 *
	 * @remarks
	 * Keep each interval monotonic until a full redraw. A caster that overlaps
	 * the old footprint was already submitted in full, even if the camera has
	 * since moved away and returned. Save those intervals for the next caster
	 * scan so it can exclude resident rows without a per-entity cache.
	 */
	public cover(current: ReceiverFootprint, previous: ReceiverFootprint, margin: number, reset: boolean): boolean {
		const source = current.#bounds;
		const bounds = this.#bounds;
		let changed = false;

		if (reset) {
			bounds.set(source);
		}

		for (let i = 0; i < AXES * STRIDE; i += STRIDE) {
			const min = source[i + 3];
			const max = source[i + 4];

			if (reset || min < bounds[i + 3] || max > bounds[i + 4]) {
				if (!reset && !changed) {
					previous.#bounds.set(bounds);
				}

				bounds[i + 3] = Math.min(bounds[i + 3], min - margin);
				bounds[i + 4] = Math.max(bounds[i + 4], max + margin);
				changed = true;
			}
		}

		return changed;
	}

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
		filterPadding: number,
		normalBias: number,
		reset: boolean
	): boolean {
		const { Eye, Ray } = ViewUniformOffset;
		const { view, projection, lodProjection } = camera;
		const basis = lodProjection.view;
		const bounds = this.#bounds;
		const slack = texel * REUSE_MARGIN;
		// A corner tap can lie on the diagonal of the comparison kernel.
		const diagonal = Math.ceil(filterPadding * Math.SQRT2);
		const margin = Math.abs(normalBias) + texel * diagonal + slack;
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

	/**
	 * Reject casters whose projected bounds miss the padded receiver interval.
	 * Refine each overlapping sphere only at the edges it crosses. A box can
	 * reach different distances along the positive and negative light axes.
	 */
	public intersects(
		x: number,
		y: number,
		z: number,
		radius: number,
		box?: Bounds3,
		rotation?: MeshPage['rotation'],
		scale?: MeshPage['scale'],
		row = 0
	): boolean {
		const bounds = this.#bounds;
		for (let i = 0; i < AXES * STRIDE; i += STRIDE) {
			const nx = bounds[i];
			const ny = bounds[i + 1];
			const nz = bounds[i + 2];
			const center = x * nx + y * ny + z * nz;
			const low = center - bounds[i + 3];
			const high = bounds[i + 4] - center;
			if (low < -radius || high < -radius) {
				return false;
			}

			if (box && (
				(low < radius && low + boxSupport(box, rotation, scale, row, nx, ny, nz) < 0) ||
				(high < radius && high + boxSupport(box, rotation, scale, row, -nx, -ny, -nz) < 0)
			)) {
				return false;
			}
		}

		return true;
	}
}
