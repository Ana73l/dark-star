import type { MeshRows } from '../renderer.resource';

import type { ClipStorage } from './animation-clips.resource';
import { findKey } from './keyframes';

type AnimationColumns = NonNullable<ReturnType<MeshRows['getPage']>>[7];

/**
 * @internal
 *
 * Pack two frame addresses and the fractional time between them for one visible
 * instance. Addresses are exact integer texel offsets within the FP32 atlas.
 * A missing, unloaded or foreign clip selects the model's rest frame at zero.
 *
 * @remarks
 * The simulation clock advances even while a mesh is culled. Resolve playback
 * from the absolute start time after visibility selection so a returning mesh
 * and its shadow sample the same pose without accumulating per-frame drift.
 */
export const packAnimation = (
	data: Float32Array,
	at: number,
	animation: AnimationColumns | undefined,
	row: number,
	asset: number,
	clips: ClipStorage | undefined,
	now: number
): void => {
	const clip = animation?.activeClip[row] ?? 0;

	if (!clip || !animation || !clips || clips.owners[clip] !== asset) {
		data[at] = data[at + 1] = data[at + 2] = 0;

		return;
	}

	const duration = clips.durations[clip];
	const last = clips.intervals[clip];
	let frame = 0;

	if (duration > 0) {
		let seconds =
			animation.startOffset[row] + (now - animation.startTime[row]) * animation.speed[row];

		if (animation.loop[row]) {
			seconds %= duration;

			if (seconds < 0) {
				seconds += duration;
			}
		}

		const times = clips.times[clip];
		seconds = Math.max(0, Math.min(duration, seconds));

		if (times) {
			const key = findKey(times, seconds);
			frame =
				key === last ? last : key + (seconds - times[key]) / (times[key + 1] - times[key]);
		} else {
			frame = (seconds / duration) * last;
		}
	}

	const first = Math.floor(frame);
	const stride = clips.strides[clip];
	const base = clips.offsets[clip] + first * stride;
	const blend = frame - first;

	data[at] = base;
	data[at + 1] = blend ? base + stride : base;
	data[at + 2] = blend;
};
