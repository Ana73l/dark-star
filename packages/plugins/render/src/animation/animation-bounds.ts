import { assert } from '@dark-star/ecs';

import { compose, identity, MATRIX_FLOATS, transformedBounds, type Matrix } from '../matrix';
import {
	AnimationChannel,
	Interpolation,
	modelBytes,
	VERTEX_FLOATS,
	type AnimationClip,
	type AnimationTrack,
	type Bounds3,
	type ModelAsset,
	type ModelPrimitive,
	type SkinAsset
} from '../model';

import { Transform } from './keyframes';
import type { ModelRig } from './model-rig';

const INFLUENCES = 4;
const VECTOR_SIZE = 3;
const CUBIC_STRIDE = 3 * VECTOR_SIZE;

// Allow for rounding in the sampled Float32 transforms and matrix products.
const TRANSFORM_TOLERANCE = 8 * 2 ** -23;

type Vector = [number, number, number];

interface Box {
	min: Vector;
	max: Vector;
}

const empty = (): Box => ({
	min: [Infinity, Infinity, Infinity],
	max: [-Infinity, -Infinity, -Infinity]
});

const include = (box: Box, axis: number, value: number): void => {
	box.min[axis] = Math.min(box.min[axis], value);
	box.max[axis] = Math.max(box.max[axis], value);
};

const merge = (box: Box, other: Bounds3): void => {
	for (let axis = 0; axis < VECTOR_SIZE; axis++) {
		box.min[axis] = Math.min(box.min[axis], other.min[axis]);
		box.max[axis] = Math.max(box.max[axis], other.max[axis]);
	}
};

/**
 * Enclose the continuous translation or scale curve. A Hermite interval lies
 * inside the convex hull of its equivalent Bézier control points. Include both
 * controls so fast changes between samples cannot escape the culling volume.
 */
const range = ({ times, values, interpolation }: AnimationTrack): Box => {
	const box = empty();
	const count = times.length;
	const cubic = interpolation === Interpolation.CubicSpline;

	for (let i = 0; i < count; i++) {
		const value = cubic ? i * CUBIC_STRIDE + VECTOR_SIZE : i * VECTOR_SIZE;
		const factor = cubic && i + 1 < count ? (times[i + 1] - times[i]) / 3 : 0;

		for (let axis = 0; axis < VECTOR_SIZE; axis++) {
			const k = value + axis;
			include(box, axis, values[k]);

			if (factor) {
				const next = k + CUBIC_STRIDE;
				include(box, axis, values[k] + factor * values[k + VECTOR_SIZE]);
				include(box, axis, values[next] - factor * values[next - VECTOR_SIZE]);
			}
		}
	}

	return box;
};

/**
 * Bound each joint by the vertices it influences, expressed in joint space.
 * A normalized, nonnegative blend lies inside the union's bounding box. The
 * transform of the node that references the skin does not participate.
 */
const includeSkin = (
	boxes: Box[],
	model: ModelAsset,
	primitive: ModelPrimitive,
	skin: SkinAsset
): void => {
	const { joints, weights, vertexCount } = primitive;

	assert(
		skin &&
			joints &&
			weights &&
			joints.length === vertexCount * INFLUENCES &&
			weights.length === joints.length,
		'Invalid glTF skin attributes'
	);

	const bytes = modelBytes(model, primitive.vertices);
	const vertices = new Float32Array(
		bytes.buffer,
		bytes.byteOffset,
		bytes.byteLength / Float32Array.BYTES_PER_ELEMENT
	);
	const { joints: jointNodes, inverseBindMatrices: matrix } = skin;
	const jointCount = jointNodes.length;

	for (let i = 0; i < vertexCount; i++) {
		const at = i * VERTEX_FLOATS;
		const first = i * INFLUENCES;
		const end = first + INFLUENCES;
		const x = vertices[at];
		const y = vertices[at + 1];
		const z = vertices[at + 2];
		let totalWeight = 0;

		for (let k = first; k < end; k++) {
			const joint: number = joints[k];
			const weight: number = weights[k];

			assert(joint < jointCount, 'Invalid glTF joint index');
			assert(Number.isFinite(weight) && weight >= 0, 'Invalid glTF joint weight');

			if (weight === 0) {
				continue;
			}

			totalWeight += weight;
			const box = boxes[jointNodes[joint]];
			const offset = joint * MATRIX_FLOATS;

			for (let axis = 0; axis < VECTOR_SIZE; axis++) {
				const j = offset + axis;

				include(
					box,
					axis,
					matrix[j] * x + matrix[j + 4] * y + matrix[j + 8] * z + matrix[j + 12]
				);
			}
		}

		assert(totalWeight > 0, 'Expected a positive glTF skin weight');
	}
};

/** @internal Scan selected scene geometry once, independent of clip length or frame rate. */
export const localBounds = (model: ModelAsset): readonly Bounds3[] => {
	const boxes = model.nodes.map(empty);
	const pending = [...model.roots];

	while (pending.length) {
		const index = pending.pop()!;
		const node = model.nodes[index];

		for (const child of node.children) {
			pending.push(child);
		}

		if (node.mesh === undefined) {
			continue;
		}

		for (const primitive of model.meshes[node.mesh].primitives) {
			if (node.skin === undefined) {
				merge(boxes[index], primitive.bounds);
			} else {
				includeSkin(boxes, model, primitive, model.skins[node.skin]);
			}
		}
	}

	return boxes;
};

const reach = ({ min, max }: Bounds3): number =>
	Math.hypot(Math.max(-min[0], max[0]), Math.max(-min[1], max[1]), Math.max(-min[2], max[2]));

const maxScale = (matrix: Matrix): number =>
	Math.max(
		Math.hypot(matrix[0], matrix[1], matrix[2]),
		Math.hypot(matrix[4], matrix[5], matrix[6]),
		Math.hypot(matrix[8], matrix[9], matrix[10])
	);

/**
 * @internal
 *
 * Bound all poses of a transform clip without choosing a sampling rate.
 *
 * @remarks
 * Walk children first. An animated rotation can move any point anywhere on
 * a sphere about the local pivot. Carry the radial limit separately so each
 * successive rotating ancestor does not inflate that sphere by sqrt(3).
 * Static transforms and moving translations retain their axis extents.
 * Morph target displacements are outside the transform evaluator.
 *
 * @param rig - Parent order and default transforms shared by the model's clips.
 * @param clip - Translation, rotation and scale channels whose motion to enclose.
 * @param local - Geometry bounds for fixed parts and joint influences.
 * @returns A conservative model-space box for the full duration of the clip.
 */
export const clipBounds = (
	rig: ModelRig,
	clip: AnimationClip,
	local: readonly Bounds3[]
): Bounds3 => {
	const { model, order, parents, rest } = rig;
	const boxes = local.map(({ min, max }): Box => ({ min: [...min], max: [...max] }));
	const radii = boxes.map((box) => (box.min[0] === Infinity ? 0 : reach(box)));
	const translations: Box[] = [];
	const scales: Box[] = [];
	const rotating = new Uint8Array(boxes.length);

	for (const track of clip.tracks) {
		if (track.channel === AnimationChannel.Translation) {
			translations[track.node] = range(track);
		} else if (track.channel === AnimationChannel.Scale) {
			scales[track.node] = range(track);
		} else if (track.channel === AnimationChannel.Rotation) {
			rotating[track.node] = 1;
		}
	}

	const result = empty();
	const matrix = identity();

	for (let i = order.length - 1; i >= 0; i--) {
		const index = order[i];
		const box = boxes[index];

		if (box.min[0] === Infinity) {
			continue;
		}

		const scale = scales[index];
		const translation = translations[index];
		let radius = radii[index];

		matrix.set(model.nodes[index].localTransform);

		if (scale) {
			const rotation = index * Transform.Stride + Transform.Rotation;

			compose(
				matrix,
				matrix[12],
				matrix[13],
				matrix[14],
				rest[rotation],
				rest[rotation + 1],
				rest[rotation + 2],
				rest[rotation + 3]
			);

			let factor = 0;

			for (let axis = 0; axis < VECTOR_SIZE; axis++) {
				const a = scale.min[axis];
				const b = scale.max[axis];
				const low = box.min[axis];
				const high = box.max[axis];

				box.min[axis] = Math.min(a * low, b * low, a * high, b * high);
				box.max[axis] = Math.max(a * low, b * low, a * high, b * high);
				factor = Math.max(factor, Math.abs(a), Math.abs(b));
			}

			radius *= factor;
		} else {
			radius *= maxScale(matrix);
		}

		const offset: Vector = [matrix[12], matrix[13], matrix[14]];
		const shift = translation ?? { min: offset, max: offset };
		matrix[12] = matrix[13] = matrix[14] = 0;

		const transformed = rotating[index] ? undefined : transformedBounds(box, matrix);
		const limit = reach(shift) + radius;
		const margin = Math.max(1, limit) * TRANSFORM_TOLERANCE;

		for (let axis = 0; axis < VECTOR_SIZE; axis++) {
			box.min[axis] = shift.min[axis] + (transformed?.min[axis] ?? -radius) - margin;
			box.max[axis] = shift.max[axis] + (transformed?.max[axis] ?? radius) + margin;
		}

		const parent = parents[index];

		if (parent < 0) {
			merge(result, box);
		} else {
			merge(boxes[parent], box);
			radii[parent] = Math.max(radii[parent], Math.min(reach(box), limit + margin));
		}
	}

	return result.min[0] === Infinity ? model.bounds : result;
};
