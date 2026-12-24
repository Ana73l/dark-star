import { assert } from '@dark-star/ecs';

import type { ModelPrimitive } from '../../model';
import { bindGeometry, packGeometry } from '../geometry';
import { optimizeVertexCache, type ReorderMesh } from '../vertex-cache';

import type { Accessors } from './accessors';
import type { GltfDocument } from './document';

type Primitive = NonNullable<GltfDocument['meshes']>[number]['primitives'][number];

const GltfPrimitiveMode = {
	Triangles: 4,
	TriangleStrip: 5,
	TriangleFan: 6
} as const;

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

const attribute = (reader: Accessors, index?: number): Float32Array<ArrayBuffer> | undefined =>
	index === undefined ? undefined : reader.floats(index);

export const readPrimitive = (
	source: Primitive,
	reader: Accessors,
	buffers: Uint8Array<ArrayBuffer>[],
	materialSlot: number,
	unlit: boolean,
	reorder?: ReorderMesh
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
		const streams = optimizeVertexCache(
			new Float32Array(packed.vertices.buffer),
			packed.indices,
			reorder
		);
		if (streams) {
			packed = { ...packed, ...streams };
		}
	}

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
