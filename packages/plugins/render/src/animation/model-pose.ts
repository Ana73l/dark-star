import { assert } from '@dark-star/ecs';

import { compose, MATRIX_FLOATS, multiply } from '../matrix';
import type { AnimationClip } from '../model';

import { sampleTimeline, Transform } from './keyframes';
import type { ModelRig } from './model-rig';

/**
 * @internal
 *
 * Reusable local transforms, model-space node matrices and skinning palettes.
 *
 * @remarks
 * Create a workspace per independent evaluation, then reuse it across frames
 * and clips of the same rig. Sampling overwrites the matrices in place. Copy
 * results into the bake destination before requesting the next sample.
 *
 * Each skin owns a contiguous array of column-major matrices in glTF joint
 * order. A joint matrix maps a bind-space vertex directly into model space.
 * Apply the entity transform once after skinning. The skinned mesh node's
 * transform must not be applied again.
 */
export class ModelPose {
	/** Packed local transforms at `nodeIndex * MATRIX_FLOATS`, including fixed nodes. */
	public readonly localMatrices: Float32Array<ArrayBuffer>;

	/** Packed model-space transforms in the original glTF node order. */
	public readonly nodeMatrices: Float32Array<ArrayBuffer>;

	/** One contiguous matrix buffer per skin, in the skin's authored joint order. */
	public readonly palettes: readonly Float32Array<ArrayBuffer>[];

	/** Shared hierarchy and timeline data. Each pose owns its writable buffers. */
	readonly #rig: ModelRig;

	/** Sampled local translation, quaternion rotation and scale for each animated node. */
	readonly #values: Float32Array;

	/**
	 * Allocate pose storage once and copy the fixed transforms from the model.
	 *
	 * @param rig - Compiled data for every clip this workspace can sample.
	 */
	public constructor(rig: ModelRig) {
		const { nodes, skins } = rig.model;
		const nodeCount = nodes.length;
		const local = new Float32Array(nodeCount * MATRIX_FLOATS);

		for (let node = 0; node < nodeCount; node++) {
			local.set(nodes[node].localTransform, node * MATRIX_FLOATS);
		}

		this.#rig = rig;
		this.#values = new Float32Array(rig.rest.length);
		this.localMatrices = local;
		this.nodeMatrices = new Float32Array(local.length);
		this.palettes = skins.map(({ joints }) => new Float32Array(joints.length * MATRIX_FLOATS));
	}

	/**
	 * Sample one clip or restore the authored pose when the clip is omitted.
	 * The result overwrites the same transform and palette buffers on every call.
	 *
	 * @param clip - A clip belonging to this rig.
	 * @param seconds - Clip-local time after the caller applies playback speed
	 * and looping. Sampling the exact duration returns the final pose.
	 */
	public evaluate(clip?: AnimationClip, seconds = 0): void {
		assert(Number.isFinite(seconds), 'Expected a finite animation time');

		const rig = this.#rig;
		const { order, parents, animated, rest, model } = rig;
		const values = this.#values;
		const local = this.localMatrices;
		const nodes = this.nodeMatrices;

		values.set(rest);

		if (clip) {
			const timelines = rig.timelines(clip);
			const timelineCount = timelines.length;

			for (let i = 0; i < timelineCount; i++) {
				sampleTimeline(timelines[i], seconds, values);
			}
		}

		const animatedCount = animated.length;

		for (let i = 0; i < animatedCount; i++) {
			const node = animated[i];
			const at = node * Transform.Stride;
			const rotation = at + Transform.Rotation;
			const scale = at + Transform.Scale;

			compose(
				local,
				values[at],
				values[at + 1],
				values[at + 2],
				values[rotation],
				values[rotation + 1],
				values[rotation + 2],
				values[rotation + 3],
				values[scale],
				values[scale + 1],
				values[scale + 2],
				node * MATRIX_FLOATS
			);
		}

		const nodeCount = order.length;

		for (let i = 0; i < nodeCount; i++) {
			const node = order[i];
			const parent = parents[node];
			const offset = node * MATRIX_FLOATS;

			if (parent < 0) {
				const end = offset + MATRIX_FLOATS;

				for (let k = offset; k < end; k++) {
					nodes[k] = local[k];
				}
			} else {
				multiply(nodes, nodes, local, offset, parent * MATRIX_FLOATS, offset);
			}
		}

		const { skins } = model;
		const skinCount = skins.length;
		const palettes = this.palettes;

		for (let i = 0; i < skinCount; i++) {
			const { joints, inverseBindMatrices } = skins[i];
			const jointCount = joints.length;
			const palette = palettes[i];

			for (let joint = 0; joint < jointCount; joint++) {
				const offset = joint * MATRIX_FLOATS;
				const node = joints[joint] * MATRIX_FLOATS;

				multiply(palette, nodes, inverseBindMatrices, offset, node, offset);
			}
		}
	}
}
