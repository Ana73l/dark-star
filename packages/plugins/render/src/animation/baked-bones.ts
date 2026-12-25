import { assert } from '@dark-star/ecs';

import { MATRIX_FLOATS } from '../matrix';
import {
	AnimationChannel,
	Interpolation,
	type AnimationClip,
	type Bounds3,
	type ModelAsset
} from '../model';

import { ModelRig } from './model-rig';

/** Three RGBA texels hold the affine rows of one model-space transform. */
export const BONE_TEXELS = 3;
export const TEXEL_FLOATS = 4;

// Linear texel addresses travel in the existing FP32 instance stream. This
// limit keeps every address exact, including the last texel of the last frame.
const MAX_SIDE = 4096;
const MAX_TEXELS = MAX_SIDE * MAX_SIDE;
const COLUMN_STRIDE = MATRIX_FLOATS / TEXEL_FLOATS;
const CAPACITY_ERROR = 'Animation exceeds the FP32 atlas capacity';

/** @internal Frame range in a model's shared animation texture, measured in texels. */
export interface BakedClip {
	readonly offset: number;
	readonly frameCount: number;
	readonly stride: number;
	/** Irregular sample times only for clips with discontinuities. */
	readonly times?: Float64Array;
	readonly bounds: Bounds3;
}

/**
 * @internal
 *
 * Immutable, frame-major RGBA32F data. Each frame contains all joint palettes
 * in skin order followed by one transform for each rigid mesh node. Offsets
 * refer to the first texel of a palette relative to the start of a frame.
 * Frame zero holds the authored rest pose for instances without an active clip.
 */
export interface BakedBones {
	readonly samples: Float32Array<ArrayBuffer>;
	/** Shifting a linear texel address right by this many bits gives its atlas row. */
	readonly rowShift: number;
	readonly width: number;
	readonly height: number;
	readonly nodeOffsets: Uint32Array;
	readonly clips: ReadonlyMap<AnimationClip, BakedClip>;
	readonly bounds: Bounds3;
}

/** @internal Generated LODs with the same nodes can reference their source's bake. */
export const modelAnimations = new WeakMap<ModelAsset, BakedBones>();

/** Transpose just the three affine rows directly into their final upload range. */
const writeMatrix = (
	data: Float32Array,
	texel: number,
	matrix: Float32Array,
	start: number
): void => {
	let at = texel * TEXEL_FLOATS;

	for (let row = start, end = start + BONE_TEXELS; row < end; row++) {
		data[at++] = matrix[row];
		data[at++] = matrix[row + COLUMN_STRIDE];
		data[at++] = matrix[row + COLUMN_STRIDE * 2];
		data[at++] = matrix[row + COLUMN_STRIDE * 3];
	}
};

/**
 * Insert a before/after pair at every STEP change, including the final key.
 * A mixed clip can still interpolate its continuous channels right up to a
 * jump. Uniform clips need neither a table nor a key search during playback.
 */
const sampleTimes = (
	clip: AnimationClip,
	intervals: number,
	capacity: number
): Float64Array | undefined => {
	const changes = new Set<number>();
	let continuous = false;

	for (const { interpolation, channel, times } of clip.tracks) {
		if (channel === AnimationChannel.Weights) {
			continue;
		}

		if (interpolation !== Interpolation.Step) {
			continuous = true;
			continue;
		}

		for (let i = 1, count = times.length; i < count; i++) {
			changes.add(times[i]);
		}
	}

	if (!changes.size) {
		return;
	}

	const steps = [...changes].sort((a, b) => a - b);
	const last = continuous ? intervals : 1;
	let length = last + 1 + 2 * steps.length;

	// A step on a regular sample replaces that sample with the pair.
	for (const time of steps) {
		const index = Math.round((time / clip.duration) * last);

		if ((index / last) * clip.duration === time) {
			length--;
		}
	}

	assert(length <= capacity, CAPACITY_ERROR);

	const Buffer = typeof SharedArrayBuffer === 'undefined' ? ArrayBuffer : SharedArrayBuffer;
	const times = new Float64Array(new Buffer(length * Float64Array.BYTES_PER_ELEMENT));
	const count = steps.length;
	let next = 0;
	let at = 0;

	for (let i = 0; i <= last; i++) {
		const time = (i / last) * clip.duration;

		while (next < count && steps[next] <= time) {
			const change = steps[next++];
			times[at++] = change;
			times[at++] = change;
		}

		if (!changes.has(time)) {
			times[at++] = time;
		}
	}

	return times;
};

/**
 * @internal
 *
 * Bake the selected clips once while the model loads. Sampling includes both
 * endpoints so a non-looping clip can hold its exact final pose. Rounding the
 * number of intervals up preserves duration for fractional frame counts.
 *
 * @param model - Decoded glTF model with a prepared hierarchy.
 * @param names - Case-sensitive animation names, shared across gameplay aliases.
 * @param fps - Target sampling rate, independent of simulation and rendering.
 */
export const bakeBones = (model: ModelAsset, names: readonly string[], fps: number): void => {
	const selected = new Set(names);
	const requested = model.clips.filter((clip) => selected.delete(clip.name));

	if (!requested.length) {
		return;
	}

	const rig = ModelRig.forModel(model);
	const { nodes, skins } = model;
	const nodeOffsets = new Uint32Array(nodes.length);
	const skinOffsets = new Uint32Array(skins.length);
	const rigid: number[] = [];
	let stride = 0;

	for (const [index, skin] of skins.entries()) {
		skinOffsets[index] = stride;
		stride += skin.joints.length * BONE_TEXELS;
	}

	for (const [index, node] of nodes.entries()) {
		if (node.mesh === undefined) {
			continue;
		}

		if (node.skin === undefined) {
			nodeOffsets[index] = stride;
			rigid.push(index);
			stride += BONE_TEXELS;
		} else {
			nodeOffsets[index] = skinOffsets[node.skin];
		}
	}

	if (!stride) {
		return;
	}

	const clips = new Map<AnimationClip, BakedClip>();
	const min: [number, number, number] = [...model.bounds.min];
	const max: [number, number, number] = [...model.bounds.max];
	let texels = stride;

	const include = (bounds: Bounds3): void => {
		for (let axis = 0; axis < 3; axis++) {
			min[axis] = Math.min(min[axis], bounds.min[axis]);
			max[axis] = Math.max(max[axis], bounds.max[axis]);
		}
	};

	// A skin's bind matrices can place its rest pose outside the mesh node's box.
	include(rig.bounds({ name: '', duration: 0, tracks: [] }));

	for (const clip of requested) {
		const intervals = clip.duration ? Math.max(1, Math.ceil(clip.duration * fps)) : 0;
		const capacity = Math.floor((MAX_TEXELS - texels) / stride);
		assert(intervals < capacity, CAPACITY_ERROR);

		const times = sampleTimes(clip, intervals, capacity);
		const frameCount = times?.length ?? intervals + 1;
		const offset = texels;
		texels += frameCount * stride;

		const bounds = rig.bounds(clip);
		include(bounds);
		clips.set(clip, { offset, frameCount, stride, times, bounds });
	}

	// The capacity checks keep the width within MAX_SIDE. Both vertex shaders
	// use the same exponent to split a linear address into a column and row.
	const rowShift = Math.ceil(Math.log2(Math.sqrt(texels)));
	const width = 1 << rowShift;
	const height = Math.ceil(texels / width);
	const samples = new Float32Array(width * height * TEXEL_FLOATS);
	const pose = rig.createPose();

	const writeFrame = (offset: number): void => {
		for (let skin = 0, count = skins.length; skin < count; skin++) {
			const palette = pose.palettes[skin];
			let at = offset + skinOffsets[skin];

			for (let i = 0, end = palette.length; i < end; i += MATRIX_FLOATS) {
				writeMatrix(samples, at, palette, i);
				at += BONE_TEXELS;
			}
		}

		for (let i = 0, count = rigid.length; i < count; i++) {
			const node = rigid[i];
			writeMatrix(
				samples,
				offset + nodeOffsets[node],
				pose.nodeMatrices,
				node * MATRIX_FLOATS
			);
		}
	};

	pose.evaluate();
	writeFrame(0);

	for (const [clip, { offset, frameCount, times }] of clips) {
		const last = frameCount - 1;

		for (let frame = 0; frame < frameCount; frame++) {
			const time = times
				? times[frame]
				: frame === last
					? clip.duration
					: (frame / last) * clip.duration;
			// glTF timestamps are FP32. A double just before the jump still lies
			// strictly after the previous distinct source key.
			const before = times && time === times[frame + 1];
			pose.evaluate(clip, before ? time * (1 - Number.EPSILON) : time);
			writeFrame(offset + frame * stride);
		}
	}

	modelAnimations.set(model, {
		samples,
		rowShift,
		width,
		height,
		nodeOffsets,
		clips,
		bounds: { min, max }
	});
};
