import type { Bounds3 } from '../model';
import type { MeshRows } from '../renderer.resource';
import { ZERO_SCALE_FALLBACK } from './instance-attributes';

type MeshBatch = NonNullable<ReturnType<MeshRows['getPage']>>;

// Allow for rounding in the GPU's float32 quaternion and scale operations.
const TRANSFORM_TOLERANCE = 8 * 2 ** -23;

/**
 * @internal
 * Returns the farthest projection of a model box relative to its entity origin.
 *
 * @remarks
 * Transform the plane normal by the transpose of the instance transform, then
 * choose the corner facing the normal in model space. This handles off-center
 * pivots and signed scale without constructing a matrix or transforming eight
 * corners per row. The result can be negative when the entire box sits behind
 * the origin along this axis.
 */
export const boxSupport = (
	bounds: Bounds3,
	rotation: MeshBatch[3] | undefined,
	scale: MeshBatch[4] | undefined,
	row: number,
	nx: number,
	ny: number,
	nz: number
): number => {
	if (rotation) {
		const x = rotation.x[row];
		const y = rotation.y[row];
		const z = rotation.z[row];
		const w = rotation.w[row];
		const tx = 2 * (y * nz - z * ny);
		const ty = 2 * (z * nx - x * nz);
		const tz = 2 * (x * ny - y * nx);
		nx += y * tz - z * ty - w * tx;
		ny += z * tx - x * tz - w * ty;
		nz += x * ty - y * tx - w * tz;
	}

	if (scale) {
		nx *= scale.x[row] || ZERO_SCALE_FALLBACK;
		ny *= scale.y[row] || ZERO_SCALE_FALLBACK;
		nz *= scale.z[row] || ZERO_SCALE_FALLBACK;
	}

	const { min, max } = bounds;
	return nx * (nx < 0 ? min[0] : max[0]) +
		ny * (ny < 0 ? min[1] : max[1]) +
		nz * (nz < 0 ? min[2] : max[2]);
};

/**
 * @internal
 * Tests a mesh against the active camera or light planes left by page culling.
 *
 * @remarks
 * The scaled sphere around the entity origin settles planes that fully contain
 * or exclude the model. Only planes crossing that sphere need the oriented box.
 * The box covers every ready LOD and baked animation pose so culling can run
 * before the camera or shadow pass chooses a level.
 */
export const meshInFrustum = (
	planes: Float32Array,
	mask: number,
	x: number,
	y: number,
	z: number,
	radius: number,
	bounds: Bounds3,
	rotation: MeshBatch[3] | undefined,
	scale: MeshBatch[4] | undefined,
	row: number
): boolean => {
	while (mask > 0) {
		const offset = (31 - Math.clz32(mask & -mask)) * 4;
		const nx = planes[offset];
		const ny = planes[offset + 1];
		const nz = planes[offset + 2];
		const distance = nx * x + ny * y + nz * z + planes[offset + 3];
		if (distance < -radius) {
			return false;
		}

		if (distance < radius &&
			distance + boxSupport(bounds, rotation, scale, row, nx, ny, nz) < -radius * TRANSFORM_TOLERANCE) {
			return false;
		}

		mask &= mask - 1;
	}

	return mask === 0;
};
