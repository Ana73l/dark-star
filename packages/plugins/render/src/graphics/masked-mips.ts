import { assert } from '@dark-star/ecs';

import { AlphaMode, type ModelAsset } from '../model';
import { maskedTexture } from './frame';

const CHANNELS = 4;
const ALPHA = 3;
const MAX_BYTE = 255;
const LINEAR_STEPS = 4096;

interface MipLevel {
	readonly width: number;
	readonly height: number;
	readonly pixels: Uint8Array<ArrayBuffer>;
}

const pending = new WeakMap<ImageBitmap, Map<number, MipLevel[]>>();

// The GPU decodes sRGB before filtering. Keep that behavior when generating
// a mask's mip levels without evaluating a power function per channel.
const linear = Float32Array.from({ length: MAX_BYTE + 1 }, (_, index) => {
	const channel = index / MAX_BYTE;

	return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
});

const srgb = Uint8ClampedArray.from({ length: LINEAR_STEPS + 1 }, (_, index) => {
	const channel = index / LINEAR_STEPS;

	return MAX_BYTE * (channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055);
});

/**
 * Reduce each source region in linear light. Weight colors by alpha so
 * transparent borders cannot introduce black fringes. Include the last
 * row and column of odd-sized images and handle one-dimensional tails.
 */
const downsample = (
	source: Uint8Array,
	width: number,
	height: number,
	target: Uint8Array,
	columns: number,
	rows: number,
	histogram: Uint32Array
): void => {
	let offset = 0;
	histogram.fill(0);

	for (let row = 0; row < rows; row++) {
		const top = row * 2;
		const bottom = row === rows - 1 ? height : top + 2;

		for (let column = 0; column < columns; column++) {
			const left = column * 2;
			const right = column === columns - 1 ? width : left + 2;
			let red = 0;
			let green = 0;
			let blue = 0;
			let alpha = 0;

			for (let y = top; y < bottom; y++) {
				let pixel = (y * width + left) * CHANNELS;

				for (let x = left; x < right; x++, pixel += CHANNELS) {
					const weight = source[pixel + ALPHA];
					red += linear[source[pixel]] * weight;
					green += linear[source[pixel + 1]] * weight;
					blue += linear[source[pixel + 2]] * weight;
					alpha += weight;
				}
			}

			const scale = alpha ? LINEAR_STEPS / alpha : 0;
			const value = Math.round(alpha / ((bottom - top) * (right - left)));
			target[offset++] = srgb[Math.round(red * scale)];
			target[offset++] = srgb[Math.round(green * scale)];
			target[offset++] = srgb[Math.round(blue * scale)];
			target[offset++] = value;
			histogram[value]++;
		}
	}
};

/**
 * Find the alpha percentile that retains the base image's covered area.
 * When several texels share the threshold, distribute the rounding error
 * across those texels so a repeated pattern cannot vanish in a single step.
 */
const preserveCoverage = (
	pixels: Uint8Array,
	histogram: Uint32Array,
	cutoff: number,
	target: number
): void => {
	let covered = 0;

	for (let value = cutoff; value <= MAX_BYTE; value++) {
		covered += histogram[value];
	}
	if (covered === target) {
		return;
	}

	let pivot = cutoff;
	if (covered > target) {
		while (covered - histogram[pivot] > target && pivot < MAX_BYTE) {
			covered -= histogram[pivot++];
		}
		covered -= histogram[pivot];
	} else {
		while (pivot > 1 && covered + histogram[pivot - 1] < target) {
			covered += histogram[--pivot];
		}
		pivot--;
	}

	// Quantization can erase faint samples from the smallest levels. Never
	// promote fully transparent texels to replace coverage that was lost.
	if (pivot === 0) {
		return;
	}

	const tied = histogram[pivot];
	const keep = target - covered;
	const gain = cutoff / pivot;
	let remainder = tied * 0.5;

	for (let i = ALPHA, end = pixels.length; i < end; i += CHANNELS) {
		const alpha = pixels[i];
		if (alpha === pivot) {
			remainder += keep;
			pixels[i] = remainder >= tied ? cutoff : cutoff - 1;
			if (remainder >= tied) {
				remainder -= tied;
			}
		} else if (alpha < pivot) {
			pixels[i] = Math.min(cutoff - 1, Math.round(alpha * gain));
		} else if (alpha < MAX_BYTE) {
			pixels[i] = Math.min(MAX_BYTE, Math.round(alpha * gain));
		}
	}
};

/**
 * @internal
 *
 * Generate only the levels below the decoded bitmap. Reuse the input buffer
 * as scratch and derive each level from unadjusted averages so the correction
 * never compounds. Each published level owns just its bytes.
 */
export const maskedMips = (
	pixels: Uint8Array<ArrayBuffer>,
	width: number,
	height: number,
	cutoff: number
): MipLevel[] => {
	let covered = 0;
	for (let i = ALPHA, end = pixels.length; i < end; i += CHANNELS) {
		covered += Number(pixels[i] >= cutoff);
	}

	const coverage = covered / (width * height);
	const histogram = new Uint32Array(MAX_BYTE + 1);
	const levels: MipLevel[] = [];
	let scratch = new Uint8Array(Math.max(1, width >> 1) * Math.max(1, height >> 1) * CHANNELS);

	while (width > 1 || height > 1) {
		const columns = Math.max(1, width >> 1);
		const rows = Math.max(1, height >> 1);
		const count = columns * rows;
		const next = scratch.subarray(0, count * CHANNELS);
		downsample(pixels, width, height, next, columns, rows, histogram);

		const output = next.slice();
		preserveCoverage(output, histogram, cutoff, Math.round(coverage * count));
		levels.push({ width: columns, height: rows, pixels: output });

		scratch = pixels;
		pixels = next;
		width = columns;
		height = rows;
	}

	return levels;
};

/** Read the original alpha once, preserving the bitmap used by the base level. */
const readMask = (image: ImageBitmap, cutoff: number): MipLevel[] => {
	const { width, height } = image;
	const canvas = typeof OffscreenCanvas === 'undefined'
		? document.createElement('canvas')
		: new OffscreenCanvas(width, height);
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d', { willReadFrequently: true });
	assert(context, 'Could not read the masked texture for mip generation');
	context.drawImage(image, 0, 0);
	const { data } = context.getImageData(0, 0, width, height);

	return maskedMips(new Uint8Array(data.buffer), width, height, cutoff);
};

/**
 * @internal
 *
 * Prepare cutouts during glTF loading so the first frame that sees a tree
 * only transfers the mip chain. Shared images can serve several models and
 * cutoffs. The weak key lets canceled loads release unclaimed levels.
 */
export const prepareMaskedMips = (model: ModelAsset): undefined => {
	for (const material of model.materials) {
		const binding = material.baseColorTexture;
		if (!binding || material.alphaMode !== AlphaMode.Mask) {
			continue;
		}

		const texture = model.textures[binding.texture];
		assert(texture, 'Missing model material texture');
		const { image, maskCutoff } = maskedTexture(texture, material);
		if (!maskCutoff || 'levels' in image) {
			continue;
		}

		let variants = pending.get(image);
		if (!variants) {
			variants = new Map();
			pending.set(image, variants);
		}
		if (!variants.has(maskCutoff)) {
			variants.set(maskCutoff, readMask(image, maskCutoff));
		}
	}
};

/**
 * @internal
 *
 * Transfer ownership to the first upload. The GPU texture cache serves
 * subsequent users. An upload retry after eviction can rebuild from the
 * decoded image without retaining a permanent second copy in CPU memory.
 */
export const takeMaskedMips = (image: ImageBitmap, cutoff: number): MipLevel[] => {
	const variants = pending.get(image);
	const levels = variants?.get(cutoff);
	variants?.delete(cutoff);

	return levels ?? readMask(image, cutoff);
};
