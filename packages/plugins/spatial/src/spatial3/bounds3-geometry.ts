import type { Bounds3Columns } from './bounds3';
import type { Ray3 } from './ray3';

/**
 * @internal
 *
 * Returns squared distance to the closest point of an axis-aligned box.
 * Points on or inside the box have zero distance. This avoids square roots
 * during ordinary nearest-neighbor and radius tests.
 *
 * @param bounds - Columnar bounds data.
 * @param row - Box to measure.
 * @param x - Point X coordinate.
 * @param y - Point Y coordinate.
 * @param z - Point Z coordinate.
 * @returns Squared Euclidean distance to the box.
 */
export const boxDistanceSquared = (
	bounds: Bounds3Columns,
	row: number,
	x: number,
	y: number,
	z: number
): number => {
	const dx = Math.max(0, bounds.minX[row] - x, x - bounds.maxX[row]);
	const dy = Math.max(0, bounds.minY[row] - y, y - bounds.maxY[row]);
	const dz = Math.max(0, bounds.minZ[row] - z, z - bounds.maxZ[row]);
	return dx * dx + dy * dy + dz * dz;
};

/**
 * @internal
 *
 * Measures distance to a box using a scaled norm. Useful when squaring the
 * query radius would underflow or overflow the numeric range.
 *
 * @param bounds - Columnar bounds data.
 * @param row - Box to measure.
 * @param x - Point X coordinate.
 * @param y - Point Y coordinate.
 * @param z - Point Z coordinate.
 * @returns Euclidean distance to the closest point of the box.
 */
export const boxDistance = (
	bounds: Bounds3Columns,
	row: number,
	x: number,
	y: number,
	z: number
): number =>
	Math.hypot(
		Math.max(0, bounds.minX[row] - x, x - bounds.maxX[row]),
		Math.max(0, bounds.minY[row] - y, y - bounds.maxY[row]),
		Math.max(0, bounds.minZ[row] - z, z - bounds.maxZ[row])
	);

/**
 * @internal
 * Returns -1 for rejection, zero for complete containment, or a mask of the
 * planes still intersecting a box. Descendants can skip already satisfied planes.
 *
 * @param planes - Six inward-facing plane equations in contiguous (x, y, z, d) order.
 * @param bounds - Columnar bounds data.
 * @param row - Box to classify.
 * @param active - Mask of planes that still need to be tested.
 * @returns -1 for rejection, 0 for containment, or the remaining plane mask.
 */
export const classifyFrustum = (
	planes: ArrayLike<number>,
	bounds: Bounds3Columns,
	row: number,
	active = 63
): number =>
	classifyBox(
		planes,
		bounds.minX[row],
		bounds.minY[row],
		bounds.minZ[row],
		bounds.maxX[row],
		bounds.maxY[row],
		bounds.maxZ[row],
		active
	);

/**
 * @internal
 *
 * Classifies an explicit axis-aligned box against the active frustum planes.
 * The outer box bounds every candidate and determines rejection. When every
 * candidate intersects a smaller box with the same minimum corner, that box
 * can prove that each candidate passes a plane. Both boxes coincide by default.
 *
 * @param planes - Six inward-facing plane equations.
 * @param minX - Minimum X coordinate of the box.
 * @param minY - Minimum Y coordinate of the box.
 * @param minZ - Minimum Z coordinate of the box.
 * @param maxX - Maximum X coordinate of the box.
 * @param maxY - Maximum Y coordinate of the box.
 * @param maxZ - Maximum Z coordinate of the box.
 * @param active - Mask of planes that require classification.
 * @param innerMaxX - Upper X limit of the box that every candidate intersects.
 * @param innerMaxY - Upper Y limit of the box that every candidate intersects.
 * @param innerMaxZ - Upper Z limit of the box that every candidate intersects.
 * @returns -1 for rejection, 0 when all candidates pass, or the remaining plane mask.
 */
export const classifyBox = (
	planes: ArrayLike<number>,
	minX: number,
	minY: number,
	minZ: number,
	maxX: number,
	maxY: number,
	maxZ: number,
	active = 63,
	innerMaxX = maxX,
	innerMaxY = maxY,
	innerMaxZ = maxZ
): number => {
	for (let plane = 0; plane < 6; plane++) {
		const bit = 1 << plane;
		if (!(active & bit)) {
			continue;
		}
		const offset = plane * 4;
		const x = planes[offset],
			y = planes[offset + 1],
			z = planes[offset + 2],
			d = planes[offset + 3];
		if (
			x * (x >= 0 ? maxX : minX) +
				y * (y >= 0 ? maxY : minY) +
				z * (z >= 0 ? maxZ : minZ) +
				d <
			0
		) {
			return -1;
		}
		if (
			x * (x >= 0 ? minX : innerMaxX) +
				y * (y >= 0 ? minY : innerMaxY) +
				z * (z >= 0 ? minZ : innerMaxZ) +
				d >=
			0
		) {
			active &= ~bit;
		}
	}
	return active;
};

/**
 * @internal
 *
 * Tests a box against the rejecting half-space of every active plane. A parent
 * volume's classification can remove planes already satisfied by all its rows.
 * Walk the remaining set bits and read only axes contributing to each dot product.
 *
 * @param planes - Six inward-facing plane equations.
 * @param bounds - Columnar bounds data.
 * @param row - Box to test.
 * @param active - Mask of planes that may still reject the box.
 * @returns Whether the box intersects or is contained by all active half-spaces.
 */
export const intersectsFrustum = (
	planes: ArrayLike<number>,
	bounds: Bounds3Columns,
	row: number,
	active: number
): boolean => {
	while (active) {
		const plane = 31 - Math.clz32(active);
		active ^= 1 << plane;
		const offset = plane * 4;
		const x = planes[offset],
			y = planes[offset + 1],
			z = planes[offset + 2];
		if (
			(x > 0 ? x * bounds.maxX[row] : x < 0 ? x * bounds.minX[row] : 0) +
				(y > 0 ? y * bounds.maxY[row] : y < 0 ? y * bounds.minY[row] : 0) +
				(z > 0 ? z * bounds.maxZ[row] : z < 0 ? z * bounds.minZ[row] : 0) +
				planes[offset + 3] <
			0
		) {
			return false;
		}
	}
	return true;
};

/**
 * @internal
 *
 * Intersects a ray with the three axis-aligned slabs of a box. Parallel axes
 * reject origins outside their slab. A ray beginning inside reports zero.
 *
 * @param ray - Ray with finite origin and normalized direction.
 * @param minX - Minimum X coordinate of the box.
 * @param minY - Minimum Y coordinate of the box.
 * @param minZ - Minimum Z coordinate of the box.
 * @param maxX - Maximum X coordinate of the box.
 * @param maxY - Maximum Y coordinate of the box.
 * @param maxZ - Maximum Z coordinate of the box.
 * @param limit - Maximum allowed distance along the ray.
 * @returns Distance to the first intersection, or Infinity for a miss.
 */
export const rayDistance = (
	ray: Ray3,
	minX: number,
	minY: number,
	minZ: number,
	maxX: number,
	maxY: number,
	maxZ: number,
	limit: number
): number => {
	let near = 0;
	let far = limit;
	const { originX, originY, originZ, directionX, directionY, directionZ } = ray;
	if (directionX === 0) {
		if (originX < minX || originX > maxX) {
			return Infinity;
		}
	} else {
		const a = (minX - originX) / directionX;
		const b = (maxX - originX) / directionX;
		near = Math.max(near, Math.min(a, b));
		far = Math.min(far, Math.max(a, b));
	}
	if (directionY === 0) {
		if (originY < minY || originY > maxY) {
			return Infinity;
		}
	} else {
		const a = (minY - originY) / directionY;
		const b = (maxY - originY) / directionY;
		near = Math.max(near, Math.min(a, b));
		far = Math.min(far, Math.max(a, b));
	}
	if (directionZ === 0) {
		if (originZ < minZ || originZ > maxZ) {
			return Infinity;
		}
	} else {
		const a = (minZ - originZ) / directionZ;
		const b = (maxZ - originZ) / directionZ;
		near = Math.max(near, Math.min(a, b));
		far = Math.min(far, Math.max(a, b));
	}
	return near <= far ? near : Infinity;
};
