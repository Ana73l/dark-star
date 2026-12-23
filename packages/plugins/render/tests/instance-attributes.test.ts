import { describe, expect, it } from 'vitest';

import { fullLayout, InstanceField, instanceLayouts } from '../src/graphics/instance-layout';
import { countMirrored, writeAttributes, writePageAttributes, ZERO_SCALE_FALLBACK } from '../src/scene/instance-attributes';

const rotation = {
	x: Float32Array.of(0, 0.5, 0),
	y: Float32Array.of(0, 0.5, 1),
	z: Float32Array.of(0, 0.5, 0),
	w: Float32Array.of(1, -0.5, 0)
};
const scale = {
	x: Float32Array.of(0, -2, 3),
	y: Float32Array.of(-1, -0, 4),
	z: Float32Array.of(-1, 5, 6)
};
const tint = {
	r: Float32Array.of(0, 0.25, 1),
	g: Float32Array.of(0.5, 1, 0),
	b: Float32Array.of(1, 0, 0.75),
	a: Float32Array.of(0, 1, 0.5)
};

describe('instance attribute packing', () => {
	it('matches individual row writes for every layout and combination of source columns', () => {
		const count = rotation.x.length;
		const start = 5;
		const fields = InstanceField.Rotation | InstanceField.Scale | InstanceField.Tint;
		for (const layout of instanceLayouts) {
			// Leave guard values on both sides of the worker's assigned range.
			const length = start + count * layout.stride + 3;
			const actual = new Float32Array(new SharedArrayBuffer(length * Float32Array.BYTES_PER_ELEMENT));
			const expected = new Float32Array(length);
			for (let mask = 0; mask <= fields; mask++) {
				const orientation = mask & InstanceField.Rotation ? rotation : undefined;
				const size = mask & InstanceField.Scale ? scale : undefined;
				const color = mask & InstanceField.Tint ? tint : undefined;
				actual.fill(-10);
				expected.fill(-10);

				for (let row = 0; row < count; row++) {
					writeAttributes(expected, start + row * layout.stride, layout, orientation, size, color, row);
				}
				writePageAttributes(actual, start, count, layout, orientation, size, color);

				expect(actual, `layout ${layout.mask}, source ${mask}`).toEqual(expected);
			}
		}
	});

	it('writes scattered rows into reused model slots without touching neighboring attributes', () => {
		const { stride } = fullLayout;
		const data = new Float32Array(2 * stride);
		writeAttributes(data, stride, fullLayout, rotation, scale, tint, 0);
		writeAttributes(data, 0, fullLayout, rotation, scale, tint, 1);
		writeAttributes(data, 0, fullLayout, undefined, undefined, tint, 2);

		expect(data.subarray(0, stride)).toEqual(Float32Array.of(0, 0, 0, 1, 1, 1, 1, 1, 0, 0.75, 0.5));
		expect(data.subarray(stride)).toEqual(Float32Array.of(0, 0, 0, 1, ZERO_SCALE_FALLBACK, -1, -1, 0, 0.5, 1, 0));

		writeAttributes(data, stride, fullLayout, rotation, scale, undefined, 1);
		expect(data.subarray(stride)).toEqual(Float32Array.of(0.5, 0.5, 0.5, -0.5, -2, ZERO_SCALE_FALLBACK, 5, 1, 1, 1, 1));
	});

	it('resets reused slots to identity and white while preserving zero opacity and signed scale', () => {
		const { stride } = fullLayout;
		const data = new Float32Array(2 * stride);
		writePageAttributes(data, 0, 2, fullLayout, rotation, scale, tint);
		const first = Float32Array.of(0, 0, 0, 1, ZERO_SCALE_FALLBACK, -1, -1, 0, 0.5, 1, 0);
		expect(data.subarray(0, stride)).toEqual(first);

		writePageAttributes(data, stride, 1, fullLayout, undefined, undefined, undefined);
		writePageAttributes(data, 0, 0, fullLayout, undefined, undefined, undefined);
		expect(data.subarray(0, stride)).toEqual(first);
		expect(data.subarray(stride)).toEqual(Float32Array.of(0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1));
	});

	it('counts only active rows with an odd number of negative axes', () => {
		const axes = {
			x: Float32Array.of(1, -1, -1, -1, -0),
			y: Float32Array.of(1, 1, -1, -1, -1),
			z: Float32Array.of(1, 1, 1, -1, 0)
		};
		expect(countMirrored(axes, 0)).toBe(0);
		expect(countMirrored(axes, 3)).toBe(1);
		expect(countMirrored(axes, 4)).toBe(2);
		expect(countMirrored(axes, 5)).toBe(3);
	});
});
