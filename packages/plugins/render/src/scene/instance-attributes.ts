import type { ClipStorage } from '../animation/animation-clips.resource';
import { packAnimation } from '../animation/pack-animation';
import type { InstanceLayout } from '../graphics/instance-layout';
import type { MeshRows } from '../renderer.resource';

export const mirrored = (x: number, y: number, z: number): boolean => (x < 0 !== y < 0) !== z < 0;
export const ZERO_SCALE_FALLBACK = 1e-8;

type MeshBatch = NonNullable<ReturnType<MeshRows['getPage']>>;

/**
 * Write one selected row into its model's attribute stream.
 *
 * @remarks
 * A model can span archetypes with different columns. Check each source column
 * once and overwrite missing values with the defaults for a reused slot.
 */
export const writeAttributes = (
	attributes: Float32Array,
	start: number,
	layout: InstanceLayout,
	rotation: MeshBatch[3] | undefined,
	scale: MeshBatch[4] | undefined,
	tint: MeshBatch[5] | undefined,
	row: number,
	receives = false,
	animation?: MeshBatch[7],
	asset = 0,
	clips?: ClipStorage,
	now = 0
): void => {
	if (layout.animation >= 0) {
		packAnimation(attributes, start + layout.animation, animation, row, asset, clips, now);
	}

	if (layout.receiver >= 0) {
		attributes[start + layout.receiver] = Number(receives);
	}
	if (layout.rotation >= 0) {
		if (rotation) {
			attributes[start] = rotation.x[row];
			attributes[start + 1] = rotation.y[row];
			attributes[start + 2] = rotation.z[row];
			attributes[start + 3] = rotation.w[row];
		} else {
			attributes[start] = attributes[start + 1] = attributes[start + 2] = 0;
			attributes[start + 3] = 1;
		}
	}
	if (layout.scale >= 0) {
		const offset = start + layout.scale;
		if (scale) {
			attributes[offset] = scale.x[row] || ZERO_SCALE_FALLBACK;
			attributes[offset + 1] = scale.y[row] || ZERO_SCALE_FALLBACK;
			attributes[offset + 2] = scale.z[row] || ZERO_SCALE_FALLBACK;
		} else {
			attributes[offset] = attributes[offset + 1] = attributes[offset + 2] = 1;
		}
	}
	if (layout.tint >= 0) {
		const offset = start + layout.tint;
		if (tint) {
			attributes[offset] = tint.r[row];
			attributes[offset + 1] = tint.g[row];
			attributes[offset + 2] = tint.b[row];
			if (layout.tintWidth === 4) {
				attributes[offset + 3] = tint.a[row];
			}
		} else {
			attributes[offset] = attributes[offset + 1] = attributes[offset + 2] = 1;
			if (layout.tintWidth === 4) {
				attributes[offset + 3] = 1;
			}
		}
	}
};

/** Count reversed winding once per accepted page, before workers reserve their output ranges. */
export const countMirrored = (scale: NonNullable<MeshBatch[4]>, count: number): number => {
	const { x, y, z } = scale;
	let flipped = 0;
	for (let row = 0; row < count; row++) {
		flipped += Number(mirrored(x[row], y[row], z[row]));
	}

	return flipped;
};

/**
 * Interleave a contiguous page into one model's attribute stream, starting at a float offset.
 *
 * @remarks
 * All rows share a layout. Resolve the source columns once per field and advance through the
 * destination by the instance stride. This keeps column lookups and layout dispatch out of
 * the inner loops. A model can span archetypes, so every missing field must overwrite the
 * previous contents of a reused slot with its default.
 */
export const writePageAttributes = (
	attributes: Float32Array,
	start: number,
	count: number,
	layout: InstanceLayout,
	rotation: MeshBatch[3] | undefined,
	scale: MeshBatch[4] | undefined,
	tint: MeshBatch[5] | undefined,
	receives = false,
	animation?: MeshBatch[7],
	asset = 0,
	clips?: ClipStorage,
	now = 0
): void => {
	const { stride } = layout;

	if (layout.animation >= 0) {
		let offset = start + layout.animation;

		for (let row = 0; row < count; row++, offset += stride) {
			packAnimation(attributes, offset, animation, row, asset, clips, now);
		}
	}

	if (layout.receiver >= 0) {
		for (let row = 0; row < count; row++) {
			attributes[start + layout.receiver + row * stride] = Number(receives);
		}
	}
	if (layout.rotation >= 0) {
		let offset = start + layout.rotation;
		if (rotation) {
			const { x, y, z, w } = rotation;
			for (let row = 0; row < count; row++, offset += stride) {
				attributes[offset] = x[row];
				attributes[offset + 1] = y[row];
				attributes[offset + 2] = z[row];
				attributes[offset + 3] = w[row];
			}
		} else {
			for (let row = 0; row < count; row++, offset += stride) {
				attributes[offset] = 0;
				attributes[offset + 1] = 0;
				attributes[offset + 2] = 0;
				attributes[offset + 3] = 1;
			}
		}
	}

	if (layout.scale >= 0) {
		let offset = start + layout.scale;
		if (scale) {
			const { x, y, z } = scale;
			for (let row = 0; row < count; row++, offset += stride) {
				attributes[offset] = x[row] || ZERO_SCALE_FALLBACK;
				attributes[offset + 1] = y[row] || ZERO_SCALE_FALLBACK;
				attributes[offset + 2] = z[row] || ZERO_SCALE_FALLBACK;
			}
		} else {
			for (let row = 0; row < count; row++, offset += stride) {
				attributes[offset] = attributes[offset + 1] = attributes[offset + 2] = 1;
			}
		}
	}

	if (layout.tint >= 0) {
		let offset = start + layout.tint;
		const alpha = layout.tintWidth === 4;
		if (tint) {
			const { r, g, b, a } = tint;
			for (let row = 0; row < count; row++, offset += stride) {
				attributes[offset] = r[row];
				attributes[offset + 1] = g[row];
				attributes[offset + 2] = b[row];
				if (alpha) {
					attributes[offset + 3] = a[row];
				}
			}
		} else {
			for (let row = 0; row < count; row++, offset += stride) {
				attributes[offset] = attributes[offset + 1] = attributes[offset + 2] = 1;
				if (alpha) {
					attributes[offset + 3] = 1;
				}
			}
		}
	}
};
