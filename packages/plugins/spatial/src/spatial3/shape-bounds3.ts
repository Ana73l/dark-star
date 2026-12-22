import { assert } from '@dark-star/ecs';
import type { ReadonlyTablePage } from '@dark-star/ecs';

import type { ShapeColumns } from '../index-sources/geometry-source';

import type { Bounds3Columns } from './bounds3';

type Vector = { x: Float32Array; y: Float32Array; z: Float32Array };
type Extents = { halfWidth: Float32Array; halfHeight: Float32Array; halfDepth: Float32Array };
type Bounds = { [K in keyof Bounds3Columns]: Float32Array };

/**
 * @internal Live columns of a page of boxes or spheres. PackedGrid3 reads
 * these columns as it assigns cells. Other backends can request the
 * projected corner columns through calculate().
 */
export class ShapeBounds3 {
	public readonly center: Vector;
	public readonly half: Vector;
	public readonly rotation?: Vector & { w: Float32Array };
	public readonly scale?: Vector;
	public readonly sphere: boolean;

	constructor(page: ReadonlyTablePage, columns: ShapeColumns) {
		this.center = page.columns[columns.position].getBatch(true) as Vector;
		this.sphere = columns.round > 0;
		if (this.sphere) {
			const { radius } = page.columns[columns.round].getBatch(true) as { radius: Float32Array };
			this.half = { x: radius, y: radius, z: radius };
		} else {
			const box = page.columns[columns.box].getBatch(true) as Extents;
			this.half = { x: box.halfWidth, y: box.halfHeight, z: box.halfDepth };
		}
		if (columns.scale) {
			this.scale = page.columns[columns.scale].getBatch(true) as Vector;
		}
		if (columns.rotation) {
			this.rotation = page.columns[columns.rotation].getBatch(true) as Vector & { w: Float32Array };
		}
	}

	/**
	 * Writes world-space bounds into reusable columns. Absolute rotation matrix
	 * rows project scaled half-extents onto the world axes. A sphere uses the
	 * largest magnitude of its scale factors to enclose all three axes.
	 */
	public calculate(count: number, target?: Bounds3Columns): Bounds {
		const { x, y, z } = this.center;
		const { x: hx, y: hy, z: hz } = this.half;
		const { scale, rotation } = this;
		let result = target as Bounds | undefined;
		if (!result || result.minX.length < count) {
			const size = x.length;
			result = {
				minX: new Float32Array(size), minY: new Float32Array(size), minZ: new Float32Array(size),
				maxX: new Float32Array(size), maxY: new Float32Array(size), maxZ: new Float32Array(size)
			};
		}
		const { minX, minY, minZ, maxX, maxY, maxZ } = result;
		for (let i = 0; i < count; i++) {
			let a = hx[i], b = hy[i], c = hz[i];
			assert(a >= 0 && b >= 0 && c >= 0, 'Spatial dimensions must be nonnegative');
			if (scale) {
				const sx = Math.abs(scale.x[i]), sy = Math.abs(scale.y[i]), sz = Math.abs(scale.z[i]);
				if (this.sphere) {
					a = b = c = a * Math.max(sx, sy, sz);
				} else {
					a *= sx;
					b *= sy;
					c *= sz;
				}
			}
			if (rotation) {
				const qx = rotation.x[i], qy = rotation.y[i], qz = rotation.z[i], qw = rotation.w[i];
				const xx = 2 * qx * qx, yy = 2 * qy * qy, zz = 2 * qz * qz;
				const xy = 2 * qx * qy, xz = 2 * qx * qz, yz = 2 * qy * qz;
				const wx = 2 * qw * qx, wy = 2 * qw * qy, wz = 2 * qw * qz;
				const dx = Math.abs(1 - yy - zz) * a + Math.abs(xy - wz) * b + Math.abs(xz + wy) * c;
				const dy = Math.abs(xy + wz) * a + Math.abs(1 - xx - zz) * b + Math.abs(yz - wx) * c;
				c = Math.abs(xz - wy) * a + Math.abs(yz + wx) * b + Math.abs(1 - xx - yy) * c;
				a = dx;
				b = dy;
			}
			minX[i] = x[i] - a;
			minY[i] = y[i] - b;
			minZ[i] = z[i] - c;
			maxX[i] = x[i] + a;
			maxY[i] = y[i] + b;
			maxZ[i] = z[i] + c;
		}
		return result;
	}
}
