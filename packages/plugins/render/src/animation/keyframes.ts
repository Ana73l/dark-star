import { assert } from '@dark-star/ecs';

import { AnimationChannel, Interpolation, type AnimationClip, type AnimationTrack } from '../model';

/** @internal Float offsets of the authored local transform in a packed node record. */
export const Transform = {
	Translation: 0,
	Rotation: 3,
	Scale: 7,
	Stride: 10
} as const;

const VECTOR_SIZE = 3;
const QUATERNION_SIZE = 4;
const CUBIC_ROWS = 3;
const NEAR_PARALLEL = 0.9995;

const OFFSETS = {
	[AnimationChannel.Translation]: Transform.Translation,
	[AnimationChannel.Rotation]: Transform.Rotation,
	[AnimationChannel.Scale]: Transform.Scale
} as const;

type TransformTrack = AnimationTrack & { readonly channel: keyof typeof OFFSETS };

/**
 * @internal
 *
 * Transform tracks that reference the same glTF input accessor. Channels
 * sharing timestamps may use different interpolation methods and output sizes.
 */
export interface Timeline {
	/** Increasing keyframe times in clip-local seconds. */
	readonly times: Float32Array;

	/** Channels that share one key search during evaluation. */
	readonly tracks: readonly TransformTrack[];

	/** Whether the group needs Hermite basis functions between keys. */
	readonly cubic: boolean;
}

const isTransformTrack = (track: AnimationTrack): track is TransformTrack =>
	track.channel !== AnimationChannel.Weights;

/** Check the time accessor once for all channels on the timeline. */
const validateTimes = (times: Float32Array): void => {
	const count = times.length;
	assert(count > 0, 'Missing glTF animation keyframes');

	let previous = -1;

	for (let i = 0; i < count; i++) {
		const time = times[i];

		assert(
			Number.isFinite(time) && time >= 0 && time > previous,
			'Expected increasing nonnegative glTF animation times'
		);

		previous = time;
	}
};

/** Reject invalid output sizes or rotations before the evaluator reads packed key data. */
const validateTrack = ({ times, values, channel, interpolation }: TransformTrack): void => {
	const cubic = interpolation === Interpolation.CubicSpline;
	const rotation = channel === AnimationChannel.Rotation;
	const width = rotation ? QUATERNION_SIZE : VECTOR_SIZE;
	const stride = cubic ? CUBIC_ROWS * width : width;

	assert(!cubic || times.length >= 2, 'Missing glTF animation keyframes');
	assert(values.length === times.length * stride, 'Invalid glTF animation output size');
	assert(values.every(Number.isFinite), 'Non-finite glTF animation value');

	if (rotation) {
		const end = values.length;

		for (let k = cubic ? width : 0; k < end; k += stride) {
			assert(
				values[k] || values[k + 1] || values[k + 2] || values[k + 3],
				'Invalid zero-length glTF rotation'
			);
		}
	}
};

/**
 * @internal
 *
 * Group transform tracks by the input arrays cached by the glTF accessor reader.
 * Reuse the original arrays so neither timestamps nor key values are copied.
 * Morph weights remain on the imported clip for a separate deformation pass.
 */
export const compileTimelines = (clip: AnimationClip): readonly Timeline[] => {
	const groups = new Map<Float32Array, TransformTrack[]>();

	for (const track of clip.tracks) {
		if (!isTransformTrack(track)) {
			continue;
		}

		const { times } = track;
		let tracks = groups.get(times);

		if (!tracks) {
			validateTimes(times);
			tracks = [];
			groups.set(times, tracks);
		}

		validateTrack(track);
		tracks.push(track);
	}

	return Array.from(groups, ([times, tracks]) => ({
		times,
		tracks,
		cubic: tracks.some((track) => track.interpolation === Interpolation.CubicSpline)
	}));
};

/** Normalize sampled rotations. A degenerate cubic can cross zero between two valid keys. */
const normalize = (out: Float32Array, offset: number, values: Float32Array, key: number): void => {
	let x = out[offset];
	let y = out[offset + 1];
	let z = out[offset + 2];
	let w = out[offset + 3];

	if (x === 0 && y === 0 && z === 0 && w === 0) {
		x = values[key];
		y = values[key + 1];
		z = values[key + 2];
		w = values[key + 3];
	}

	const inverse = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
	out[offset] = x * inverse;
	out[offset + 1] = y * inverse;
	out[offset + 2] = z * inverse;
	out[offset + 3] = w * inverse;
};

/**
 * @internal
 *
 * Find the last key at or before a seek, holding either endpoint outside the range.
 * At a duplicated bake time this selects the pose immediately after a step.
 */
export const findKey = (times: Float32Array | Float64Array, time: number): number => {
	let left = 0;
	let right = times.length - 1;

	if (time >= times[right]) {
		return right;
	}

	while (right - left > 1) {
		const middle = (left + right) >>> 1;

		if (time < times[middle]) {
			right = middle;
		} else {
			left = middle;
		}
	}

	return left;
};

/**
 * @internal
 *
 * Sample every transform channel on a timeline into the packed local pose.
 * The interval, linear fraction and cubic coefficients depend only on time.
 * Spherical interpolation still needs the two rotations of each joint.
 *
 * @remarks
 * Cubic tangents are derivatives per second, so their weights include the
 * key interval. Preserve the authored signs for cubic quaternions and use
 * the shortest arc for linear quaternion interpolation.
 *
 * @param timeline - Validated channels sharing one set of timestamps.
 * @param time - Clip-local time in seconds.
 * @param out - Reusable translation, rotation and scale records indexed by node.
 */
export const sampleTimeline = (timeline: Timeline, time: number, out: Float32Array): void => {
	const { times, tracks } = timeline;
	const count = tracks.length;
	const left = findKey(times, time);
	const startTime = times[left];
	const duration = time > startTime && left + 1 < times.length ? times[left + 1] - startTime : 0;
	const t = duration ? (time - startTime) / duration : 0;
	const u = 1 - t;

	let endWeight = 0;
	let outgoing = 0;
	let incoming = 0;

	if (timeline.cubic && duration) {
		endWeight = t * t * (3 - 2 * t);
		outgoing = t * u * u * duration;
		incoming = t * t * (t - 1) * duration;
	}

	for (let index = 0; index < count; index++) {
		const { node, values, channel, interpolation } = tracks[index];
		const rotation = channel === AnimationChannel.Rotation;
		const width = rotation ? QUATERNION_SIZE : VECTOR_SIZE;
		const cubic = interpolation === Interpolation.CubicSpline;
		const offset = node * Transform.Stride + OFFSETS[channel];
		const a = cubic ? (CUBIC_ROWS * left + 1) * width : left * width;

		if (!duration || interpolation === Interpolation.Step) {
			for (let i = 0; i < width; i++) {
				out[offset + i] = values[a + i];
			}
		} else if (cubic) {
			const b = a + CUBIC_ROWS * width;

			for (let i = 0; i < width; i++) {
				out[offset + i] =
					(1 - endWeight) * values[a + i] +
					outgoing * values[a + width + i] +
					endWeight * values[b + i] +
					incoming * values[b - width + i];
			}
		} else {
			const b = a + width;
			let start = u;
			let end = t;

			if (rotation) {
				const dot =
					values[a] * values[b] +
					values[a + 1] * values[b + 1] +
					values[a + 2] * values[b + 2] +
					values[a + 3] * values[b + 3];
				const cosine = Math.abs(dot);

				if (cosine < NEAR_PARALLEL) {
					const angle = Math.acos(cosine);
					const inverse = 1 / Math.sin(angle);
					start = Math.sin(u * angle) * inverse;
					end = Math.sin(t * angle) * inverse;
				}

				if (dot < 0) {
					end = -end;
				}
			}

			for (let i = 0; i < width; i++) {
				out[offset + i] = start * values[a + i] + end * values[b + i];
			}
		}

		if (rotation) {
			normalize(out, offset, values, a);
		}
	}
};
