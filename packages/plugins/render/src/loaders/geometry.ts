import type { GeometryData } from '@dark-star/graphics';

import { IndexFormat, VERTEX_FLOATS, type Bounds3, type ModelPrimitive } from '../model';

const UINT16_VERTEX_CAPACITY = 0x1_0000;
const POSITION_SIZE = 3;
const UV_SIZE = 2;
const COLOR_SIZE = 4;
const TRIANGLE_SIZE = 3;
const NORMAL_OFFSET = POSITION_SIZE;
const UV_OFFSET = NORMAL_OFFSET + POSITION_SIZE;
const SECOND_UV_OFFSET = UV_OFFSET + UV_SIZE;
const COLOR_OFFSET = SECOND_UV_OFFSET + UV_SIZE;

/** @internal Shared vertex layout before assigning model-local buffers and material slots. */
export interface PackedGeometry {
	readonly vertices: Uint8Array<ArrayBuffer>;
	readonly indices?: Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>;
	readonly hasVertexColors: boolean;
	readonly vertexCount: number;
	readonly bounds: Bounds3;
}

/** @internal Write the normalized face cross product to the three consecutive vertices. */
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
		vertices[offset + NORMAL_OFFSET] = length ? x / length : 0;
		vertices[offset + NORMAL_OFFSET + 1] = length ? y / length : 1;
		vertices[offset + NORMAL_OFFSET + 2] = length ? z / length : 0;
	}
};

/**
 * @internal
 *
 * Interleaves triangle attributes once at load time. Lit geometry without normals
 * expands indexed faces so a hard edge can have a distinct normal on each side.
 * Unlit meshes can keep the original indices and omit the extra work.
 *
 * @param data - Validated vertex streams in local space.
 * @param unlit - Whether the surface can skip normal generation.
 * @returns CPU buffers reusable across models and GPU backends.
 */
export const packGeometry = (data: GeometryData, unlit: boolean): PackedGeometry => {
	const { positions, normals, uvs: uv0, uvs2: uv1, colors: color, indices: indexOrder } = data;
	const count = positions.length / POSITION_SIZE;
	const colorWidth = color === undefined ? 0 : color.length / count;
	const generateNormals = normals === undefined && !unlit;
	const expand = generateNormals && indexOrder !== undefined;
	const vertexCount = expand ? indexOrder.length : count;

	const vertices = new Float32Array(vertexCount * VERTEX_FLOATS);
	const min: [number, number, number] = [Infinity, Infinity, Infinity];
	const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

	for (let vertex = 0; vertex < vertexCount; vertex++) {
		const row = expand ? indexOrder[vertex] : vertex;
		const offset = vertex * VERTEX_FLOATS;

		for (let axis = 0; axis < POSITION_SIZE; axis++) {
			const value = positions[row * POSITION_SIZE + axis];
			min[axis] = Math.min(min[axis], value);
			max[axis] = Math.max(max[axis], value);
			vertices[offset + axis] = value;
			vertices[offset + NORMAL_OFFSET + axis] = normals?.[row * POSITION_SIZE + axis] ?? 0;
		}

		vertices[offset + UV_OFFSET] = uv0?.[row * UV_SIZE] ?? 0;
		vertices[offset + UV_OFFSET + 1] = uv0?.[row * UV_SIZE + 1] ?? 0;
		vertices[offset + SECOND_UV_OFFSET] = uv1?.[row * UV_SIZE] ?? 0;
		vertices[offset + SECOND_UV_OFFSET + 1] = uv1?.[row * UV_SIZE + 1] ?? 0;

		for (let lane = 0; lane < COLOR_SIZE; lane++) {
			vertices[offset + COLOR_OFFSET + lane] =
				lane < colorWidth ? color![row * colorWidth + lane] : 1;
		}
	}

	if (generateNormals) {
		for (let a = 0; a < vertices.length; a += TRIANGLE_SIZE * VERTEX_FLOATS) {
			writeNormals(vertices, a, a + VERTEX_FLOATS, a + 2 * VERTEX_FLOATS);
		}
	}

	let indices: PackedGeometry['indices'];

	if (indexOrder && !expand) {
		if (indexOrder instanceof Uint16Array) {
			indices =
				indexOrder.buffer instanceof ArrayBuffer
					? (indexOrder as Uint16Array<ArrayBuffer>)
					: indexOrder.slice();
		} else if (count <= UINT16_VERTEX_CAPACITY) {
			indices = Uint16Array.from(indexOrder);
		} else {
			indices =
				indexOrder.buffer instanceof ArrayBuffer
					? (indexOrder as Uint32Array<ArrayBuffer>)
					: indexOrder.slice();
		}
	}

	return {
		vertices: new Uint8Array(vertices.buffer),
		vertexCount,
		indices,
		hasVertexColors: color !== undefined,
		bounds: { min, max }
	};
};

/**
 * @internal
 *
 * Assigns model-local buffer indices while retaining the packed data by reference.
 * A primitive's material slot is independent of the geometry's storage.
 */
export const bindGeometry = (
	data: PackedGeometry,
	buffers: Uint8Array<ArrayBuffer>[],
	materialSlot: number
): ModelPrimitive => {
	const { vertices, indices, bounds, vertexCount, hasVertexColors } = data;
	const buffer = buffers.push(vertices) - 1;

	if (indices) {
		buffers.push(new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength));
	}

	return {
		vertices: { buffer, byteOffset: 0, byteLength: vertices.byteLength },
		vertexCount,
		hasVertexColors,
		indices: indices && {
			data: { buffer: buffer + 1, byteOffset: 0, byteLength: indices.byteLength },
			format: indices instanceof Uint16Array ? IndexFormat.Uint16 : IndexFormat.Uint32,
			count: indices.length
		},
		materialSlot,
		bounds,
		morphTargets: []
	};
};
