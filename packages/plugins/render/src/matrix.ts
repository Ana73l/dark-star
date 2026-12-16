import type { Bounds3 } from './model';

const FRUSTUM_PLANE_COUNT = 6;
const FLOATS_PER_PLANE = 4;

/** @internal Storage for a frustum's plane normals and distances. */
export const FRUSTUM_PLANE_FLOATS = FRUSTUM_PLANE_COUNT * FLOATS_PER_PLANE;

/** @internal A box lies entirely outside at least one plane. */
export const OUTSIDE_FRUSTUM = -1;

/** @internal Returns the planes that still need sphere tests inside this box. */
export const classifyBounds = (planes: Float32Array, bounds: Float64Array): number => {
	const minX = bounds[0];
	const minY = bounds[1];
	const minZ = bounds[2];
	const maxX = bounds[3];
	const maxY = bounds[4];
	const maxZ = bounds[5];
	let mask = 0;

	for (let offset = 0; offset < FRUSTUM_PLANE_FLOATS; offset += FLOATS_PER_PLANE) {
		const x = planes[offset];
		const y = planes[offset + 1];
		const z = planes[offset + 2];
		const distance = planes[offset + 3];
		const near =
			x * (x >= 0 ? minX : maxX) +
			y * (y >= 0 ? minY : maxY) +
			z * (z >= 0 ? minZ : maxZ) +
			distance;

		if (near >= 0) {
			continue;
		}

		const far =
			x * (x >= 0 ? maxX : minX) +
			y * (y >= 0 ? maxY : minY) +
			z * (z >= 0 ? maxZ : minZ) +
			distance;

		if (far < 0) {
			return OUTSIDE_FRUSTUM;
		}

		mask |= 1 << (offset / FLOATS_PER_PLANE);
	}

	return mask;
};

/** @internal Column-major matrix. */
export type Matrix = Float32Array<ArrayBuffer>;

/** @internal */
export const identity = (): Matrix =>
	new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** @internal The destination must be separate from both inputs. */
export const multiply = (out: Matrix, a: Matrix, b: Matrix): void => {
	for (let column = 0; column < 16; column += 4) {
		const x = b[column];
		const y = b[column + 1];
		const z = b[column + 2];
		const w = b[column + 3];

		for (let row = 0; row < 4; row++) {
			out[column + row] = a[row] * x + a[row + 4] * y + a[row + 8] * z + a[row + 12] * w;
		}
	}
};

/** @internal */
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
	sz = 1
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

	out[0] = (1 - yy - zz) * sx;
	out[1] = (xy + wz) * sx;
	out[2] = (xz - wy) * sx;
	out[3] = 0;

	out[4] = (xy - wz) * sy;
	out[5] = (1 - xx - zz) * sy;
	out[6] = (yz + wx) * sy;
	out[7] = 0;

	out[8] = (xz + wy) * sz;
	out[9] = (yz - wx) * sz;
	out[10] = (1 - xx - yy) * sz;
	out[11] = 0;

	out[12] = px;
	out[13] = py;
	out[14] = pz;
	out[15] = 1;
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

/** @internal */
export const sphereVisible = (
	planes: Float32Array,
	mask: number,
	x: number,
	y: number,
	z: number,
	radius: number
): boolean => {
	while (mask !== 0) {
		const plane = (31 - Math.clz32(mask & -mask)) * FLOATS_PER_PLANE;

		if (
			planes[plane] * x + planes[plane + 1] * y + planes[plane + 2] * z + planes[plane + 3] <
			-radius
		) {
			return false;
		}

		mask &= mask - 1;
	}

	return true;
};
