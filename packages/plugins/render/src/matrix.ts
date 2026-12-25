import { assert } from '@dark-star/ecs';

import type { Bounds3 } from './model';

const FRUSTUM_PLANE_COUNT = 6;
const FLOATS_PER_PLANE = 4;
const FRUSTUM_CORNERS = 8;
const MIN_CORNER_DETERMINANT = 1e-6;

/** @internal Storage for a frustum's plane normals and distances. */
export const FRUSTUM_PLANE_FLOATS = FRUSTUM_PLANE_COUNT * FLOATS_PER_PLANE;

/** @internal All six camera planes require an instance test. */
export const ALL_PLANES = (1 << FRUSTUM_PLANE_COUNT) - 1;

/** @internal A box lies entirely outside at least one plane. */
export const OUTSIDE_FRUSTUM = -1;

/** @internal Column-major matrix. */
export type Matrix = Float32Array<ArrayBuffer>;

/** @internal Number of floats per 4x4 matrix in a packed transform buffer. */
export const MATRIX_FLOATS = 16;

/** @internal */
export const identity = (): Matrix =>
	new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/**
 * @internal
 *
 * Write the column-major product `a × b` directly into a matrix buffer.
 * Offsets count floats. Disjoint matrices may share the same backing array,
 * which lets a child read its parent's transform without creating a view.
 *
 * @param out - Destination buffer. The output range must overlap neither input.
 * @param a - Left operand.
 * @param b - Right operand.
 * @param outOffset - First float of the destination matrix.
 * @param aOffset - First float of the left operand.
 * @param bOffset - First float of the right operand.
 */
export const multiply = (
	out: Matrix,
	a: Matrix,
	b: Float32Array,
	outOffset = 0,
	aOffset = 0,
	bOffset = 0
): void => {
	for (let column = 0; column < MATRIX_FLOATS; column += 4) {
		const input = bOffset + column;
		const output = outOffset + column;
		const x = b[input];
		const y = b[input + 1];
		const z = b[input + 2];
		const w = b[input + 3];

		for (let row = 0; row < 4; row++) {
			const index = aOffset + row;
			out[output + row] =
				a[index] * x + a[index + 4] * y + a[index + 8] * z + a[index + 12] * w;
		}
	}
};

/**
 * @internal
 *
 * Compose translation, unit quaternion rotation and scale in column-major
 * order. The optional offset selects the first float in a packed matrix buffer.
 */
export const compose = (
	out: Matrix,
	px: number,
	py: number,
	pz: number,
	x: number,
	y: number,
	z: number,
	w: number,
	sx = 1,
	sy = 1,
	sz = 1,
	offset = 0
): void => {
	const xx = 2 * x * x;
	const xy = 2 * x * y;
	const xz = 2 * x * z;
	const yy = 2 * y * y;
	const yz = 2 * y * z;
	const zz = 2 * z * z;
	const wx = 2 * w * x;
	const wy = 2 * w * y;
	const wz = 2 * w * z;

	out[offset] = (1 - yy - zz) * sx;
	out[offset + 1] = (xy + wz) * sx;
	out[offset + 2] = (xz - wy) * sx;
	out[offset + 3] = 0;

	out[offset + 4] = (xy - wz) * sy;
	out[offset + 5] = (1 - xx - zz) * sy;
	out[offset + 6] = (yz + wx) * sy;
	out[offset + 7] = 0;

	out[offset + 8] = (xz + wy) * sz;
	out[offset + 9] = (yz - wx) * sz;
	out[offset + 10] = (1 - xx - yy) * sz;
	out[offset + 11] = 0;

	out[offset + 12] = px;
	out[offset + 13] = py;
	out[offset + 14] = pz;
	out[offset + 15] = 1;
};

/** @internal Inverse transpose of the linear transform, with a sign for mirrored geometry. */
export const normalTransform = (out: Matrix, matrix: Matrix): number => {
	const ax = matrix[0];
	const ay = matrix[1];
	const az = matrix[2];
	const bx = matrix[4];
	const by = matrix[5];
	const bz = matrix[6];
	const cx = matrix[8];
	const cy = matrix[9];
	const cz = matrix[10];

	const x = by * cz - bz * cy;
	const y = bz * cx - bx * cz;
	const z = bx * cy - by * cx;
	const determinant = ax * x + ay * y + az * z;
	const inverse = determinant === 0 ? 1 : 1 / determinant;

	out[0] = x * inverse;
	out[1] = y * inverse;
	out[2] = z * inverse;
	out[4] = (cy * az - cz * ay) * inverse;
	out[5] = (cz * ax - cx * az) * inverse;
	out[6] = (cx * ay - cy * ax) * inverse;
	out[8] = (ay * bz - az * by) * inverse;
	out[9] = (az * bx - ax * bz) * inverse;
	out[10] = (ax * by - ay * bx) * inverse;

	return determinant < 0 ? -1 : 1;
};

/** @internal Inverts a rigid camera transform. */
export const cameraView = (view: Matrix, camera: Matrix): void => {
	for (let column = 0; column < 3; column++) {
		for (let row = 0; row < 3; row++) {
			view[column * 4 + row] = camera[row * 4 + column];
		}
	}

	const x = camera[12];
	const y = camera[13];
	const z = camera[14];

	for (let row = 0; row < 3; row++) {
		view[12 + row] = -(view[row] * x + view[4 + row] * y + view[8 + row] * z);
	}
};

/** @internal */
export const perspective = (
	projection: Matrix,
	aspect: number,
	fovY: number,
	near: number,
	far: number
): void => {
	assert(
		fovY > 0 && fovY < Math.PI && near > 0 && far > near && Number.isFinite(far),
		'Invalid perspective camera projection'
	);

	const f = 1 / Math.tan(fovY / 2);
	projection.fill(0);
	projection[0] = f / aspect;
	projection[5] = f;
	projection[10] = (far + near) / (near - far);
	projection[11] = -1;
	projection[14] = (2 * far * near) / (near - far);
};

/** @internal */
export const orthographic = (
	projection: Matrix,
	aspect: number,
	height: number,
	near: number,
	far: number
): void => {
	assert(
		height > 0 && Number.isFinite(height) && far > near && Number.isFinite(far - near),
		'Invalid orthographic camera projection'
	);

	projection.fill(0);
	projection[0] = 2 / (height * aspect);
	projection[5] = 2 / height;
	projection[10] = 2 / (near - far);
	projection[14] = (far + near) / (near - far);
	projection[15] = 1;
};

/** @internal Fits a box to an affine-transformed local bound. */
export const transformedBounds = (bounds: Bounds3, matrix: Matrix): Bounds3 => {
	const min: [number, number, number] = [0, 0, 0];
	const max: [number, number, number] = [0, 0, 0];

	for (let row = 0; row < 3; row++) {
		let low = matrix[12 + row];
		let high = low;

		for (let column = 0; column < 3; column++) {
			const a = matrix[column * 4 + row] * bounds.min[column];
			const b = matrix[column * 4 + row] * bounds.max[column];
			low += Math.min(a, b);
			high += Math.max(a, b);
		}

		min[row] = low;
		max[row] = high;
	}

	return { min, max };
};

/** @internal Six normalized planes for a WebGL-style clip volume. */
export const frustumPlanes = (out: Float32Array, matrix: Matrix): void => {
	for (let plane = 0; plane < FRUSTUM_PLANE_COUNT; plane++) {
		const axis = plane >> 1;
		const sign = plane % 2 === 0 ? 1 : -1;
		const x = matrix[3] + sign * matrix[axis];
		const y = matrix[7] + sign * matrix[4 + axis];
		const z = matrix[11] + sign * matrix[8 + axis];
		const inverse = 1 / Math.hypot(x, y, z);
		const offset = plane * FLOATS_PER_PLANE;
		out[offset] = x * inverse;
		out[offset + 1] = y * inverse;
		out[offset + 2] = z * inverse;
		out[offset + 3] = (matrix[15] + sign * matrix[12 + axis]) * inverse;
	}
};

/**
 * Tests whether the previous spatial query contains the entire current camera
 * frustum, including the radius allowed for indexed mesh centers in both.
 *
 * @remarks
 * Intersect one plane from each opposing pair to obtain the eight corners.
 * A convex query contains the entire volume if it contains every corner.
 * Use the actual clipping planes so rounding of the far plane, changes in
 * aspect ratio and orthographic zoom all follow the exact mesh tests.
 * Fall back to a fresh query for ill-conditioned or non-finite intersections.
 */
export const containsFrustum = (outer: Float64Array, inner: Float32Array, padding: number): boolean => {
	for (let corner = 0; corner < FRUSTUM_CORNERS; corner++) {
		const a = (corner & 1) * FLOATS_PER_PLANE;
		const b = (2 + ((corner >> 1) & 1)) * FLOATS_PER_PLANE;
		const c = (4 + (corner >> 2)) * FLOATS_PER_PLANE;
		const ax = inner[a];
		const ay = inner[a + 1];
		const az = inner[a + 2];
		const bx = inner[b];
		const by = inner[b + 1];
		const bz = inner[b + 2];
		const cx = inner[c];
		const cy = inner[c + 1];
		const cz = inner[c + 2];
		const nx = by * cz - bz * cy;
		const ny = bz * cx - bx * cz;
		const nz = bx * cy - by * cx;
		const determinant = ax * nx + ay * ny + az * nz;
		if (!(Math.abs(determinant) > MIN_CORNER_DETERMINANT)) {
			return false;
		}

		// Solve the three plane equations without allocating a matrix or vector.
		const u = -(inner[a + 3] + padding) / determinant;
		const v = -(inner[b + 3] + padding) / determinant;
		const w = -(inner[c + 3] + padding) / determinant;
		const x = nx * u + (cy * az - cz * ay) * v + (ay * bz - az * by) * w;
		const y = ny * u + (cz * ax - cx * az) * v + (az * bx - ax * bz) * w;
		const z = nz * u + (cx * ay - cy * ax) * v + (ax * by - ay * bx) * w;

		for (let i = 0; i < outer.length; i += FLOATS_PER_PLANE) {
			const distance = x * outer[i] + y * outer[i + 1] + z * outer[i + 2] + outer[i + 3];
			if (!(distance + padding > 0)) {
				return false;
			}
		}
	}

	return true;
};
