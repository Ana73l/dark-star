import { assert } from '@dark-star/ecs';

import { MATRIX_FLOATS } from '../matrix';
import { AnimationChannel, type AnimationClip, type Bounds3, type ModelAsset } from '../model';

import { clipBounds, localBounds } from './animation-bounds';
import { compileTimelines, Transform, type Timeline } from './keyframes';
import { ModelPose } from './model-pose';

/** Original glTF values before composition loses signs or collapses a scale axis. */
interface NodeTransform {
	readonly translation?: readonly number[];
	readonly rotation?: readonly number[];
	readonly scale?: readonly number[];
	readonly matrix?: readonly number[];
}

const NO_PARENT = -1;

/**
 * Build a parent index and a breadth-first traversal in the original node numbering.
 * The queue grows as children are discovered. A cycle leaves nodes outside the queue.
 */
const compileHierarchy = (nodes: ModelAsset['nodes']) => {
	const nodeCount = nodes.length;
	const parents = new Int32Array(nodeCount).fill(NO_PARENT);
	const order = new Uint32Array(nodeCount);

	for (let node = 0; node < nodeCount; node++) {
		for (const child of nodes[node].children) {
			assert(
				Number.isInteger(child) && parents[child] === NO_PARENT,
				'Invalid glTF node parent'
			);

			parents[child] = node;
		}
	}

	let count = 0;

	for (let node = 0; node < nodeCount; node++) {
		if (parents[node] === NO_PARENT) {
			order[count++] = node;
		}
	}

	for (let i = 0; i < count; i++) {
		for (const child of nodes[order[i]].children) {
			order[count++] = child;
		}
	}

	assert(count === nodeCount, 'Cycle in glTF node hierarchy');

	return { parents, order };
};

/** Each joint must address an existing node and a complete inverse bind matrix. */
const validateSkins = ({ skins, nodes }: ModelAsset): void => {
	for (const skin of skins) {
		assert(
			skin.joints.length > 0 &&
				skin.inverseBindMatrices.length >= skin.joints.length * MATRIX_FLOATS &&
				skin.inverseBindMatrices.every(Number.isFinite),
			'Invalid glTF inverse bind matrices'
		);

		for (const joint of skin.joints) {
			assert(joint < nodes.length, 'Missing glTF joint node');
		}
	}
};

/** Collect nodes to recompose and reject competing channels within a single clip. */
const animatedNodes = (
	clips: readonly AnimationClip[],
	sources: readonly NodeTransform[]
): Uint32Array => {
	const animated = new Set<number>();
	const masks = new Uint8Array(sources.length);

	for (const clip of clips) {
		masks.fill(0);

		for (const { node, channel } of clip.tracks) {
			const source = sources[node];
			assert(source && Number.isInteger(node), 'Missing glTF animation target');

			if (channel === AnimationChannel.Weights) {
				continue;
			}

			const mask = 1 << channel;
			assert(!source.matrix, 'Animated glTF nodes must use TRS transforms');
			assert(!(masks[node] & mask), 'Duplicate glTF animation target');

			masks[node] |= mask;
			animated.add(node);
		}
	}

	return Uint32Array.from(animated);
};

/** Preserve the authored defaults of channels that a clip leaves untouched. */
const restTransforms = (sources: readonly NodeTransform[], animated: Uint32Array): Float32Array => {
	const rest = new Float32Array(sources.length * Transform.Stride);

	for (const node of animated) {
		const { translation, rotation, scale } = sources[node];
		const start = node * Transform.Stride;

		assert(
			(!translation || translation.length === 3) &&
				(!rotation || rotation.length === 4) &&
				(!scale || scale.length === 3),
			'Invalid glTF node transform'
		);

		rest.set(translation ?? [0, 0, 0], start + Transform.Translation);
		rest.set(rotation ?? [0, 0, 0, 1], start + Transform.Rotation);
		rest.set(scale ?? [1, 1, 1], start + Transform.Scale);
	}

	return rest;
};

/**
 * @internal
 *
 * Shared, read-only animation data for a decoded model.
 *
 * @remarks
 * Compile the hierarchy once, including joints outside the selected mesh's
 * subtree. A parent always precedes its children even if the file lists the
 * nodes in reverse order. Only nodes with animated transforms need composition
 * during sampling. All other nodes retain their original local matrices.
 */
export class ModelRig {
	/**
	 * Prepare a rig before publishing the model. Models without clips skip allocation.
	 *
	 * @param model - Decoded glTF asset that owns the hierarchy and tracks.
	 * @param sources - Original node transforms in the same order as the decoded nodes.
	 */
	public static prepare(model: ModelAsset, sources: readonly NodeTransform[]): void {
		if (model.clips.length) {
			ModelRig.#models.set(model, new ModelRig(model, sources));
		}
	}

	/**
	 * Resolve the shared rig when loading a named clip or preparing an offline bake.
	 *
	 * @param model - The same model instance passed to {@link ModelRig.prepare}.
	 * @returns The rig shared by all clips on this model.
	 */
	public static forModel(model: ModelAsset): ModelRig {
		const rig = ModelRig.#models.get(model);
		assert(rig, 'Expected a model with animation data');

		return rig;
	}

	/** Keep rig ownership tied to the lifetime of the decoded model. */
	static readonly #models = new WeakMap<ModelAsset, ModelRig>();

	/** Decoded model shared by all poses and named clips. */
	public readonly model: ModelAsset;

	/** Parent node index, or -1 for a root. */
	public readonly parents: Int32Array;

	/** Parent-first traversal of all nodes, including joints outside the mesh subtree. */
	public readonly order: Uint32Array;

	/** Node indices whose local transforms can change in at least one clip. */
	public readonly animated: Uint32Array;

	/** Packed translation, rotation and scale defaults indexed by node. */
	public readonly rest: Float32Array;

	/** Timestamp groups compiled once per clip and shared across independent poses. */
	readonly #timelines = new Map<AnimationClip, readonly Timeline[]>();

	/** Local geometry bounds shared by all clip envelope calculations. */
	#localBounds?: readonly Bounds3[];

	/**
	 * Validate the hierarchy and prepare sampling data at import time. A pose
	 * can then sample any clip without rebuilding the traversal or track groups.
	 */
	private constructor(model: ModelAsset, sources: readonly NodeTransform[]) {
		const { parents, order } = compileHierarchy(model.nodes);
		validateSkins(model);

		this.model = model;
		this.parents = parents;
		this.order = order;
		this.animated = animatedNodes(model.clips, sources);
		this.rest = restTransforms(sources, this.animated);

		for (const clip of model.clips) {
			this.#timelines.set(clip, compileTimelines(clip));
		}
	}

	/** Return the channel groups for a clip belonging to this model. */
	public timelines(clip: AnimationClip): readonly Timeline[] {
		const timelines = this.#timelines.get(clip);

		assert(timelines, 'Expected an animation clip belonging to this rig');

		return timelines;
	}

	/** Allocate an independent sampling workspace. Reuse it for all clips on this rig. */
	public createPose(): ModelPose {
		return new ModelPose(this);
	}

	/**
	 * Compute model-space bounds for a clip during loading. The first request
	 * scans the geometry, and subsequent clips share the resulting local boxes.
	 */
	public bounds(clip: AnimationClip): Bounds3 {
		this.#localBounds ??= localBounds(this.model);

		return clipBounds(this, clip, this.#localBounds);
	}
}
