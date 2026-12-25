import { assert } from '@dark-star/ecs';

import type { ModelPrimitive } from '../../model';
import { bindGeometry, packGeometry } from '../geometry';
import { optimizeVertexCache } from '../vertex-cache';

import type { Accessors } from './accessors';
import type { GltfDocument } from './document';

type Primitive = NonNullable<GltfDocument['meshes']>[number]['primitives'][number];

const GltfPrimitiveMode = {
	Triangles: 4,
	TriangleStrip: 5,
	TriangleFan: 6
} as const;

/**
 * Expands glTF triangle strips and fans into an explicit list of faces.
 *
 * @remarks
 * Strip triangles alternate winding, so every other face swaps its first
 * two corners. A fan keeps the first index as the center of every face.
 * An existing triangle list can be used directly.
 *
 * @param indices - Vertex rows in the source primitive's draw order.
 * @param mode - glTF primitive mode describing how the rows form faces.
 * @returns A list of index triples preserving the authored face orientation.
 * @throws When the mode is unsupported or a triangle list has an incomplete face.
 */
const triangles = (indices: Uint32Array<ArrayBuffer>, mode: number): Uint32Array<ArrayBuffer> => {
	if (mode === GltfPrimitiveMode.Triangles) {
		assert(indices.length % 3 === 0, 'Invalid glTF triangle count');

		return indices;
	}

	assert(
		mode === GltfPrimitiveMode.TriangleStrip || mode === GltfPrimitiveMode.TriangleFan,
		'The renderer supports triangle meshes'
	);
	const isFan = mode === GltfPrimitiveMode.TriangleFan;
	const out = new Uint32Array(Math.max(0, indices.length - 2) * 3);

	for (let i = 2; i < indices.length; i++) {
		const row = (i - 2) * 3;
		out[row] = isFan ? indices[0] : indices[i - (i % 2 === 0 ? 2 : 1)];
		out[row + 1] = isFan ? indices[i - 1] : indices[i - (i % 2 === 0 ? 1 : 2)];
		out[row + 2] = indices[i];
	}

	return out;
};

/**
 * Reads an optional vertex stream without creating placeholder rows.
 *
 * @param reader - Accessor reader shared across the document.
 * @param index - Attribute accessor index, including zero for the first accessor.
 * @returns The decoded values, or `undefined` when the primitive omits the stream.
 */
const attribute = (reader: Accessors, index?: number): Float32Array<ArrayBuffer> | undefined =>
	index === undefined ? undefined : reader.floats(index);

/**
 * @internal
 *
 * Decodes one glTF primitive and binds its geometry to the model's buffers.
 *
 * @remarks
 * Lit geometry without normals expands into separate corners for flat shading.
 * In that case the joint, weight and morph streams follow the expanded order.
 * For geometry that stays indexed, cache optimization is restricted to rigid
 * primitives without morph targets because separate deformation streams still
 * address the original rows. Blended materials retain their draw order.
 *
 * @param source - Primitive attributes, draw mode and optional source indices.
 * @param reader - Accessor reader for the current glTF document.
 * @param buffers - Model-local array that receives the packed geometry buffers.
 * @param materialSlot - Resolved material slot, including the default when omitted.
 * @param unlit - Whether the material can skip generating missing normals.
 * @param reorder - Whether the material permits changing triangle order.
 * @returns Bound geometry with deformation data aligned to its vertex rows.
 * @throws When required data is missing, stream dimensions disagree, indices
 * are out of range or the draw mode cannot be converted to triangles.
 */
export const readPrimitive = (
	source: Primitive,
	reader: Accessors,
	buffers: Uint8Array<ArrayBuffer>[],
	materialSlot: number,
	unlit: boolean,
	reorder: boolean
): ModelPrimitive => {
	const p = source.attributes;
	assert(p.POSITION !== undefined, 'glTF primitive is missing POSITION');
	const positions = reader.floats(p.POSITION);
	const normals = attribute(reader, p.NORMAL);
	const uv0 = attribute(reader, p.TEXCOORD_0);
	const uv1 = attribute(reader, p.TEXCOORD_1);
	const color = attribute(reader, p.COLOR_0);
	const count = positions.length / 3;
	assert(Number.isInteger(count), 'Invalid glTF position accessor');
	assert(normals === undefined || normals.length === count * 3, 'Invalid glTF normal accessor');
	assert(uv0 === undefined || uv0.length === count * 2, 'Invalid glTF texture coordinates');
	assert(uv1 === undefined || uv1.length === count * 2, 'Invalid glTF texture coordinates');
	const colorWidth = color === undefined ? 0 : color.length / count;
	assert(
		color === undefined || colorWidth === 3 || colorWidth === 4,
		'Invalid glTF color accessor'
	);

	const mode = source.mode ?? GltfPrimitiveMode.Triangles;
	assert(
		mode === GltfPrimitiveMode.Triangles ||
			mode === GltfPrimitiveMode.TriangleStrip ||
			mode === GltfPrimitiveMode.TriangleFan,
		'The renderer supports triangle meshes'
	);
	const indexOrder =
		source.indices === undefined && mode === GltfPrimitiveMode.Triangles
			? undefined
			: triangles(
					source.indices === undefined
						? Uint32Array.from({ length: count }, (_, i) => i)
						: reader.indices(source.indices),
					mode
				);
	assert(
		count > 0 && (indexOrder ? indexOrder.length > 0 : count % 3 === 0),
		'Invalid glTF triangle count'
	);

	if (indexOrder !== undefined) {
		for (const index of indexOrder) {
			assert(index < count, 'glTF index exceeds vertex count');
		}
	}

	let packed = packGeometry(
		{ positions, normals, uvs: uv0, uvs2: uv1, colors: color, indices: indexOrder },
		unlit
	);

	// Skin and morph streams use the source vertex numbering independently.
	if (
		reorder &&
		packed.indices &&
		p.JOINTS_0 === undefined &&
		p.WEIGHTS_0 === undefined &&
		!source.targets?.length
	) {
		const streams = optimizeVertexCache(new Float32Array(packed.vertices.buffer), packed.indices);
		if (streams) {
			packed = { ...packed, ...streams };
		}
	}

	/**
	 * Aligns a separate deformation stream with the packed vertex order.
	 *
	 * @param values - Optional source rows for a skin attribute or morph target.
	 * @returns The original stream when numbering is unchanged, expanded rows when
	 * normals required separate face corners, or `undefined` for a missing stream.
	 */
	const retain = (
		values: Float32Array<ArrayBuffer> | undefined
	): Float32Array<ArrayBuffer> | undefined => {
		if (values === undefined || !indexOrder || packed.indices) {
			return values;
		}

		const width = values.length / count;
		const expanded = new Float32Array(packed.vertexCount * width);

		for (let row = 0; row < packed.vertexCount; row++) {
			const start = indexOrder[row] * width;
			expanded.set(values.subarray(start, start + width), row * width);
		}

		return expanded;
	};

	const joints = retain(attribute(reader, p.JOINTS_0));

	return {
		...bindGeometry(packed, buffers, materialSlot),
		joints: joints === undefined ? undefined : Uint16Array.from(joints),
		weights: retain(attribute(reader, p.WEIGHTS_0)),
		morphTargets:
			source.targets?.map((target) => ({
				position: retain(attribute(reader, target.POSITION)),
				normal: retain(attribute(reader, target.NORMAL)),
				tangent: retain(attribute(reader, target.TANGENT))
			})) ?? []
	};
};
