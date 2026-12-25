import { BONE_TEXELS, TEXEL_FLOATS, type BakedBones } from '../animation/baked-bones';
import { VERTEX_FLOATS, type ModelAsset, type ModelPrimitive } from '../model';

import { UNUSED_VERTEX } from './vertex-cache';

const AXES = 3;
const TRANSFORM_FLOATS = BONE_TEXELS * TEXEL_FLOATS;
const INFLUENCES = 4;
const POSE_COUNT = 4;
const POSE_WEIGHT = 4;

// Bound the temporary motion samples to about 3 MiB per primitive.
const MAX_PROBES = 256;
const MAX_CANDIDATES = 1024;

// Three normal components and two UV0 coordinates.
const PRIMARY_ATTRIBUTES = 5;

/** Offsets into the FP32 atlas, measured in floats from the start of the texture. */
interface Pose {
	readonly rest: number;
	readonly frame: number;
}

/** @internal Joint indices and weights use the same vertex numbering as the packed geometry. */
export type SkinStreams = Required<Pick<ModelPrimitive, 'joints' | 'weights'>>;

/**
 * @internal
 *
 * Coincident vertices can belong to separately moving surfaces. Only weld
 * them when the same palette entries and weights drive both positions.
 */
export const sameInfluences = ({ joints, weights }: SkinStreams, a: number, b: number): boolean => {
	const left = a * INFLUENCES;
	const right = b * INFLUENCES;

	for (let i = 0; i < INFLUENCES; i++) {
		if (joints[left + i] !== joints[right + i] || weights[left + i] !== weights[right + i]) {
			return false;
		}
	}

	return true;
};

/**
 * @internal
 *
 * Apply the final fetch order to every influence of each surviving vertex.
 * Joint numbers address the original palette, even when a distant mesh uses
 * only a subset of its joints.
 */
export const compactSkin = (skin: SkinStreams, remap: Uint32Array, count: number): SkinStreams => {
	const joints = new Uint16Array(count * INFLUENCES);
	const weights = new Float32Array(count * INFLUENCES);

	for (let row = 0, rows = remap.length; row < rows; row++) {
		if (remap[row] === UNUSED_VERTEX) {
			continue;
		}

		const from = row * INFLUENCES;
		const to = remap[row] * INFLUENCES;
		for (let i = 0; i < INFLUENCES; i++) {
			joints[to + i] = skin.joints[from + i];
			weights[to + i] = skin.weights[from + i];
		}
	}

	return { joints, weights };
};

/**
 * @internal
 *
 * Collect the distinct palettes used by each mesh in the selected scene. A mesh
 * can appear on several nodes with different skins. Each palette starts at the
 * same offset within every frame, including the rest frame at the atlas origin.
 */
export const meshPalettes = (model: ModelAsset, animation: BakedBones) => {
	const palettes = new Map<number, Set<number>>();
	const pending = [...model.roots];

	while (pending.length) {
		const index = pending.pop()!;
		const { children, mesh, skin } = model.nodes[index];

		for (const child of children) {
			pending.push(child);
		}

		if (mesh === undefined || skin === undefined) {
			continue;
		}

		let offsets = palettes.get(mesh);
		if (!offsets) {
			offsets = new Set();
			palettes.set(mesh, offsets);
		}
		offsets.add(animation.nodeOffsets[index] * TEXEL_FLOATS);
	}

	return palettes;
};

/**
 * Read stored frames directly so the samples on either side of a stepped key
 * remain distinct, even at the same timestamp. For long recordings, spread
 * the probe budget over the frame range and include both endpoints.
 */
const candidates = (animation: BakedBones, palettes: Set<number>): Pose[] => {
	let frames = 0;
	for (const clip of animation.clips.values()) {
		frames += clip.frameCount;
	}

	const total = frames * palettes.size;
	const count = Math.min(total, MAX_CANDIDATES);
	const step = (total - 1) / Math.max(1, count - 1);
	const poses: Pose[] = [];
	let start = 0;

	for (const rest of palettes) {
		for (const { offset, stride, frameCount } of animation.clips.values()) {
			const end = start + frameCount;

			while (poses.length < count) {
				const index = Math.round(poses.length * step);
				if (index >= end) {
					break;
				}

				const frame = rest + (offset + (index - start) * stride) * TEXEL_FLOATS;
				poses.push({ rest, frame });
			}
			start = end;
		}
	}

	return poses;
};

/** Apply the same normalized joint weights and affine rows as GPU skinning. */
const position = (
	vertices: Float32Array,
	skin: SkinStreams,
	row: number,
	samples: Float32Array,
	offset: number,
	output: Float32Array,
	at: number
): void => {
	const start = row * VERTEX_FLOATS;
	const x = vertices[start];
	const y = vertices[start + 1];
	const z = vertices[start + 2];
	const { joints, weights } = skin;
	let px = 0;
	let py = 0;
	let pz = 0;
	let total = 0;

	for (let i = row * INFLUENCES, end = i + INFLUENCES; i < end; i++) {
		const weight = weights[i];
		if (!weight) {
			continue;
		}

		const p = offset + joints[i] * TRANSFORM_FLOATS;
		px += weight * (samples[p] * x + samples[p + 1] * y + samples[p + 2] * z + samples[p + 3]);
		py +=
			weight *
			(samples[p + 4] * x + samples[p + 5] * y + samples[p + 6] * z + samples[p + 7]);
		pz +=
			weight *
			(samples[p + 8] * x + samples[p + 9] * y + samples[p + 10] * z + samples[p + 11]);
		total += weight;
	}

	output[at] = px / total;
	output[at + 1] = py / total;
	output[at + 2] = pz / total;
};

/**
 * Estimate deformation at a fixed set of vertices across the primitive.
 * Center the displacement vectors so a long root translation cannot crowd
 * out a bend at a knee or shoulder.
 */
const probeMotion = (
	vertices: Float32Array,
	skin: SkinStreams,
	samples: Float32Array,
	poses: readonly Pose[]
) => {
	const rows = vertices.length / VERTEX_FLOATS;
	const probes = Math.min(MAX_PROBES, rows);
	const stride = probes * AXES;
	const count = poses.length;
	const rest = new Float32Array(stride);
	const motion = new Float32Array((count + 1) * stride);

	for (let i = 0; i < count; i++) {
		const pose = poses[i];
		const base = i * stride;
		const update = !i || pose.rest !== poses[i - 1].rest;
		let x = 0;
		let y = 0;
		let z = 0;

		for (let j = 0; j < probes; j++) {
			const row = Math.floor(((j + 0.5) * rows) / probes);
			const at = base + j * AXES;
			if (update) {
				position(vertices, skin, row, samples, pose.rest, rest, j * AXES);
			}

			position(vertices, skin, row, samples, pose.frame, motion, at);
			motion[at] -= rest[j * AXES];
			motion[at + 1] -= rest[j * AXES + 1];
			motion[at + 2] -= rest[j * AXES + 2];
			x += motion[at];
			y += motion[at + 1];
			z += motion[at + 2];
		}

		x /= probes;
		y /= probes;
		z /= probes;
		for (let j = base, end = base + stride; j < end; j += AXES) {
			motion[j] -= x;
			motion[j + 1] -= y;
			motion[j + 2] -= z;
		}
	}

	return { motion, stride };
};

/**
 * Choose the frame farthest from rest, then repeatedly maximize the distance
 * to the nearest selected pose. Stop once all remaining poses are duplicates.
 */
const selectPoses = (
	vertices: Float32Array,
	skin: SkinStreams,
	animation: BakedBones,
	palettes: Set<number>
): Pose[] => {
	const poses = candidates(animation, palettes);
	const count = poses.length;
	const { motion, stride } = probeMotion(vertices, skin, animation.samples, poses);
	const nearest = new Float64Array(count).fill(Infinity);
	const selected: Pose[] = [];

	// The zero-filled final row represents no displacement from rest.
	let last = count * stride;
	while (selected.length < POSE_COUNT) {
		let best = 0;
		let winner = -1;
		for (let i = 0; i < count; i++) {
			let distance = 0;
			const start = i * stride;
			for (let j = 0; j < stride; j++) {
				const delta = motion[start + j] - motion[last + j];
				distance += delta * delta;
			}

			nearest[i] = Math.min(nearest[i], distance);
			if (nearest[i] > best) {
				best = nearest[i];
				winner = i;
			}
		}

		if (winner < 0) {
			break;
		}

		selected.push(poses[winner]);
		last = winner * stride;
	}

	return selected;
};

/**
 * @internal
 *
 * Build simplifier attributes once per primitive, shared by every requested LOD.
 * Each selected pose contributes three model-space displacement channels, so the
 * attribute budget is independent of the number of joints. Divide by the longest
 * rest-pose extent to give the same motion comparable weight across asset units.
 *
 * @returns Interleaved appearance and motion attributes, or undefined when
 * the sampled surface stays rigid under translation.
 */
export const skinAttributes = (
	vertices: Float32Array,
	skin: SkinStreams,
	animation: BakedBones,
	palettes: Set<number>
) => {
	const poses = selectPoses(vertices, skin, animation, palettes);
	if (!poses.length) {
		return;
	}

	// Omit constant trailing attributes such as unused UV1 and white vertex colors.
	const rows = vertices.length / VERTEX_FLOATS;
	let appearance = PRIMARY_ATTRIBUTES;
	for (let i = VERTEX_FLOATS, end = vertices.length; i < end; i += VERTEX_FLOATS) {
		for (let j = VERTEX_FLOATS - 1; j >= AXES + appearance; j--) {
			if (vertices[i + j] !== vertices[j]) {
				appearance = j + 1 - AXES;
				break;
			}
		}
	}

	const stride = appearance + poses.length * AXES;
	const attributes = new Float32Array(rows * stride);
	const rest = new Float32Array(rows * AXES);
	const { samples } = animation;

	for (let row = 0; row < rows; row++) {
		const start = row * VERTEX_FLOATS + AXES;
		for (let j = 0; j < appearance; j++) {
			attributes[row * stride + j] = vertices[start + j];
		}
	}

	let palette = -1;
	let scale = 0;
	for (const [i, pose] of poses.entries()) {
		if (palette !== pose.rest) {
			palette = pose.rest;
			const min = [Infinity, Infinity, Infinity];
			const max = [-Infinity, -Infinity, -Infinity];

			for (let row = 0; row < rows; row++) {
				const at = row * AXES;
				position(vertices, skin, row, samples, palette, rest, at);
				for (let axis = 0; axis < AXES; axis++) {
					min[axis] = Math.min(min[axis], rest[at + axis]);
					max[axis] = Math.max(max[axis], rest[at + axis]);
				}
			}

			const size = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
			scale = size > 0 ? 1 / size : 0;
		}

		for (let row = 0; row < rows; row++) {
			const at = row * stride + appearance + i * AXES;
			position(vertices, skin, row, samples, pose.frame, attributes, at);

			for (let axis = 0; axis < AXES; axis++) {
				attributes[at + axis] = (attributes[at + axis] - rest[row * AXES + axis]) * scale;
			}
		}
	}

	return { attributes, stride, appearance, weight: POSE_WEIGHT / Math.sqrt(poses.length) };
};
