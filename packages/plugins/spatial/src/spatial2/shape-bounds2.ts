import { assert } from '@dark-star/ecs';
import type { ReadonlyTablePage } from '@dark-star/ecs';

import type { ShapeColumns } from '../index-sources/geometry-source';

import type { Bounds2Columns } from './bounds2';

type Vector = { x: Float32Array; y: Float32Array };
type Extents = { halfWidth: Float32Array; halfHeight: Float32Array };
type Bounds = { [K in keyof Bounds2Columns]: Float32Array };

/**
 * @internal Projects a page of local rectangles or circles into world coordinates.
 * Scale acts on the local axes before rotation. Circles use the larger
 * absolute scale factor so their bounds enclose nonuniform scaling.
 */
export class ShapeBounds2 {
	private readonly center: Vector;
	private readonly half: Vector;
	private readonly rotation?: Float32Array;
	private readonly scale?: Vector;
	private readonly circle: boolean;

	constructor(page: ReadonlyTablePage, columns: ShapeColumns) {
		this.center = page.columns[columns.position].getBatch(true) as Vector;
		this.circle = columns.round > 0;
		if (this.circle) {
			const { radius } = page.columns[columns.round].getBatch(true) as { radius: Float32Array };
			this.half = { x: radius, y: radius };
		} else {
			const box = page.columns[columns.box].getBatch(true) as Extents;
			this.half = { x: box.halfWidth, y: box.halfHeight };
		}
		if (columns.scale) {
			this.scale = page.columns[columns.scale].getBatch(true) as Vector;
		}
		if (columns.rotation) {
			const { radians } = page.columns[columns.rotation].getBatch(true) as { radians: Float32Array };
			this.rotation = radians;
		}
	}

	/** Fills the active prefix of the caller's bounds columns. */
	public calculate(count: number, target?: Bounds2Columns): Bounds {
		const { x, y } = this.center;
		const { x: hx, y: hy } = this.half;
		const { scale, rotation } = this;
		let result = target as Bounds | undefined;
		if (!result || result.minX.length < count) {
			const size = x.length;
			result = {
				minX: new Float32Array(size), minY: new Float32Array(size),
				maxX: new Float32Array(size), maxY: new Float32Array(size)
			};
		}
		const { minX, minY, maxX, maxY } = result;
		if (!rotation && !scale) {
			for (let i = 0; i < count; i++) {
				const a = hx[i], b = hy[i];
				assert(a >= 0 && b >= 0, 'Spatial dimensions must be nonnegative');
				minX[i] = x[i] - a;
				minY[i] = y[i] - b;
				maxX[i] = x[i] + a;
				maxY[i] = y[i] + b;
			}
			return result;
		}
		for (let i = 0; i < count; i++) {
			let a = hx[i], b = hy[i];
			assert(a >= 0 && b >= 0, 'Spatial dimensions must be nonnegative');
			if (scale) {
				const sx = Math.abs(scale.x[i]), sy = Math.abs(scale.y[i]);
				if (this.circle) {
					a = b = a * Math.max(sx, sy);
				} else {
					a *= sx;
					b *= sy;
				}
			}
			if (rotation) {
				const cos = Math.abs(Math.cos(rotation[i]));
				const sin = Math.abs(Math.sin(rotation[i]));
				const dx = cos * a + sin * b;
				b = sin * a + cos * b;
				a = dx;
			}
			minX[i] = x[i] - a;
			minY[i] = y[i] - b;
			maxX[i] = x[i] + a;
			maxY[i] = y[i] + b;
		}
		return result;
	}
}
