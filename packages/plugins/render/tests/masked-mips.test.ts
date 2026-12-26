import { describe, expect, it } from 'vitest';

import { maskedMips } from '../src/graphics/masked-mips';

const levels = (source: Uint8Array<ArrayBuffer>, width: number, height: number, cutoff = 128) => {
	const result = maskedMips(source, width, height, cutoff);
	for (const { width: columns, height: rows, pixels } of result) {
		expect(pixels.length).toBe(columns * rows * 4);
	}

	return result;
};

describe('alpha-tested mipmaps', () => {
	it.each([32, 128, 224])('retains the nearest representable coverage at cutoff %i', (cutoff) => {
		// All 2 x 2 blocks average to the same alpha. A global multiplier
		// alone would turn this pattern entirely solid or entirely invisible.
		const pixels = new Uint8Array(8 * 8 * 4);
		for (let i = 0; i < 64; i++) {
			pixels[i * 4 + 3] = i % 2 === 0 && (i & 8) === 0 ? 255 : 0;
		}

		const chain = levels(pixels, 8, 8, cutoff);
		const counts = chain.map(({ pixels }) =>
			pixels.filter((alpha, index) => index % 4 === 3 && alpha >= cutoff).length
		);
		expect(counts).toEqual([4, 1, 0]);
	});

	it('averages color in linear light and ignores RGB behind fully transparent pixels', () => {
		const pixels = Uint8Array.of(
			255, 0, 0, 255, 0, 255, 0, 255,
			0, 0, 255, 0, 0, 0, 255, 0
		);
		const [last] = levels(pixels, 2, 2);

		expect([...last.pixels]).toEqual([188, 188, 0, 128]);
	});

	it.each([[7, 3], [3, 7], [1, 7], [7, 1]])('includes the last texel of a %i by %i image', (w, h) => {
		const pixels = new Uint8Array(w * h * 4);
		pixels.set([255, 0, 0, 255], pixels.length - 4);
		const [first, last] = levels(pixels, w, h);

		expect(first.width).toBe(Math.max(1, w >> 1));
		expect(first.height).toBe(Math.max(1, h >> 1));
		expect(first.pixels.at(-4)).toBe(255);
		expect(last.pixels).toHaveLength(4);
		expect(last.pixels[0]).toBe(255);
	});

	it('leaves solid and empty masks unchanged and skips a one-pixel image', () => {
		expect(levels(new Uint8Array(4), 1, 1)).toHaveLength(0);
		for (const alpha of [0, 255]) {
			const chain = levels(new Uint8Array(4 * 4 * 4).fill(alpha), 4, 4);
			expect(chain.every(({ pixels }) => pixels.every((value) => value === alpha))).toBe(true);
		}
	});
});
