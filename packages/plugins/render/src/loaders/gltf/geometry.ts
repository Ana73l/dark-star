import { assert } from '@dark-star/ecs';

import { IndexFormat, VERTEX_FLOATS, type BufferSpan, type ModelPrimitive } from '../../model';
import type { Accessors } from './accessors';
import type { GltfDocument } from './document';

type Primitive = NonNullable<GltfDocument['meshes']>[number]['primitives'][number];

const UINT16_VERTEX_CAPACITY = 0x1_0000;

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

const append = (
	buffers: Uint8Array<ArrayBuffer>[],
	data: ArrayBufferView<ArrayBuffer>
): BufferSpan => {
	const buffer = buffers.length;
	buffers.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));

	return { buffer, byteOffset: 0, byteLength: data.byteLength };
};

const writeNormals = (vertices: Float32Array, a: number, b: number, c: number): void => {
	const ux = vertices[b] - vertices[a];
	const uy = vertices[b + 1] - vertices[a + 1];
	const uz = vertices[b + 2] - vertices[a + 2];
	const vx = vertices[c] - vertices[a];
	const vy = vertices[c + 1] - vertices[a + 1];
	const vz = vertices[c + 2] - vertices[a + 2];
	const x = uy * vz - uz * vy;
	const y = uz * vx - ux * vz;
	const z = ux * vy - uy * vx;
	const length = Math.hypot(x, y, z);

	for (let offset = a; offset <= c; offset += VERTEX_FLOATS) {
		vertices[offset + 3] = length ? x / length : 0;
		vertices[offset + 4] = length ? y / length : 1;
		vertices[offset + 5] = length ? z / length : 0;
	}
};

const attribute = (reader: Accessors, index?: number): Float32Array<ArrayBuffer> | undefined =>
	index === undefined ? undefined : reader.floats(index);

export const readPrimitive = (
	source: Primitive,
	reader: Accessors,
	buffers: Uint8Array<ArrayBuffer>[],
	materialSlot: number,
	unlit: boolean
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
	const generateNormals = normals === undefined && !unlit;
	const expand = generateNormals && indexOrder !== undefined;
	const vertexCount = expand ? indexOrder.length : count;
	assert(
		vertexCount > 0 && (indexOrder !== undefined || vertexCount % 3 === 0),
		'Invalid glTF triangle count'
	);

	if (indexOrder !== undefined) {
		for (const index of indexOrder) {
			assert(index < count, 'glTF index exceeds vertex count');
		}
	}

	const vertices = new Float32Array(vertexCount * VERTEX_FLOATS);
	const min: [number, number, number] = [Infinity, Infinity, Infinity];
	const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

	for (let vertex = 0; vertex < vertexCount; vertex++) {
		const row = expand ? indexOrder[vertex] : vertex;
		const offset = vertex * VERTEX_FLOATS;

		for (let axis = 0; axis < 3; axis++) {
			const value = positions[row * 3 + axis];
			min[axis] = Math.min(min[axis], value);
			max[axis] = Math.max(max[axis], value);
			vertices[offset + axis] = value;
			vertices[offset + 3 + axis] = normals?.[row * 3 + axis] ?? 0;
		}

		vertices[offset + 6] = uv0?.[row * 2] ?? 0;
		vertices[offset + 7] = uv0?.[row * 2 + 1] ?? 0;
		vertices[offset + 8] = uv1?.[row * 2] ?? 0;
		vertices[offset + 9] = uv1?.[row * 2 + 1] ?? 0;

		for (let lane = 0; lane < 4; lane++) {
			vertices[offset + 10 + lane] = lane < colorWidth ? color![row * colorWidth + lane] : 1;
		}
	}

	if (generateNormals) {
		for (let a = 0; a < vertices.length; a += 3 * VERTEX_FLOATS) {
			writeNormals(vertices, a, a + VERTEX_FLOATS, a + 2 * VERTEX_FLOATS);
		}
	}

	const retain = (
		values: Float32Array<ArrayBuffer> | undefined
	): Float32Array<ArrayBuffer> | undefined => {
		if (values === undefined || !expand) {
			return values;
		}

		const width = values.length / count;
		const expanded = new Float32Array(vertexCount * width);

		for (let row = 0; row < vertexCount; row++) {
			const start = indexOrder[row] * width;
			expanded.set(values.subarray(start, start + width), row * width);
		}

		return expanded;
	};

	const indexData =
		indexOrder === undefined || expand
			? undefined
			: count <= UINT16_VERTEX_CAPACITY
				? Uint16Array.from(indexOrder)
				: indexOrder;
	const joints = retain(attribute(reader, p.JOINTS_0));

	return {
		vertices: append(buffers, vertices),
		vertexCount,
		hasVertexColors: color !== undefined,
		indices:
			indexData === undefined
				? undefined
				: {
						data: append(buffers, indexData),
						format:
							indexData instanceof Uint16Array
								? IndexFormat.Uint16
								: IndexFormat.Uint32,
						count: indexData.length
					},
		materialSlot,
		bounds: { min, max },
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
