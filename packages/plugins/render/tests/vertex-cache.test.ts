import { afterEach, describe, expect, it, vi } from 'vitest';

import { GltfLoader } from '../src/loaders/gltf/gltf-loader';
import { optimizeVertexCache } from '../src/loaders/vertex-cache';
import {
	IndexFormat,
	modelBytes,
	VERTEX_FLOATS,
	type ModelAsset,
	type ModelPrimitive
} from '../src/model';

afterEach(() => {
	vi.unstubAllGlobals();
});

// Each quad's second triangle comes after the cache has evicted its first two shared vertices.
const quads = 12;
const order = [
	...Array.from({ length: quads }, (_, i) => [4 * i, 4 * i + 1, 4 * i + 2]).flat(),
	...Array.from({ length: quads }, (_, i) => [4 * i + 2, 4 * i + 1, 4 * i + 3]).flat()
];

const loadQuads = async () => {
	const count = quads * 4;
	const positions = new Float32Array(count * 3);
	for (let i = 0; i < count; i++) {
		positions[i * 3] = 2 * Math.floor(i / 4) + (i % 2);
		positions[i * 3 + 1] = Math.floor((i % 4) / 2);
	}

	const data = new Uint8Array(positions.byteLength + order.length * 2);
	data.set(new Uint8Array(positions.buffer));
	new Uint16Array(data.buffer, positions.byteLength).set(order);

	const shared = { attributes: { POSITION: 0 }, indices: 1, material: 0 };
	const document = {
		asset: { version: '2.0' },
		nodes: [{ mesh: 0 }],
		buffers: [{ uri: 'mesh.bin', byteLength: data.byteLength }],
		bufferViews: [
			{ buffer: 0, byteLength: positions.byteLength },
			{ buffer: 0, byteOffset: positions.byteLength, byteLength: order.length * 2 }
		],
		accessors: [
			{ bufferView: 0, componentType: 5126, count, type: 'VEC3' },
			{ bufferView: 1, componentType: 5123, count: order.length, type: 'SCALAR' }
		],
		meshes: [
			{
				primitives: [
					shared,
					{ ...shared, material: 1 },
					{ ...shared, targets: [{ POSITION: 0 }] }
				]
			}
		],
		materials: [
			{ extensions: { KHR_materials_unlit: {} } },
			{ extensions: { KHR_materials_unlit: {} }, alphaMode: 'BLEND' }
		]
	};
	vi.stubGlobal('fetch', async (url: URL) =>
		url.pathname.endsWith('.gltf') ? Response.json(document) : new Response(data)
	);

	return new GltfLoader().load(new URL('https://example.test/mesh.gltf'));
};

const triangles = (model: ModelAsset, primitive: ModelPrimitive) => {
	const indices = primitive.indices!;
	expect(indices.format).toBe(IndexFormat.Uint16);
	const indexBytes = modelBytes(model, indices.data);
	const vertexBytes = modelBytes(model, primitive.vertices);
	const rows = new Uint16Array(indexBytes.buffer, indexBytes.byteOffset, indices.count);
	const vertices = new Float32Array(
		vertexBytes.buffer,
		vertexBytes.byteOffset,
		primitive.vertexCount * VERTEX_FLOATS
	);

	return Array.from({ length: rows.length / 3 }, (_, i) => {
		const triangle: number[] = [];
		for (let corner = 0; corner < 3; corner++) {
			const start = rows[i * 3 + corner] * VERTEX_FLOATS;
			triangle.push(...vertices.subarray(start, start + VERTEX_FLOATS));
		}
		return triangle.join(',');
	});
};

describe('vertex cache optimization', () => {
	it('preserves oriented triangles and leaves blended and morphed streams in source order', async () => {
		const model = await loadQuads();
		const [opaque, blended, morphed] = model.meshes[0].primitives;
		const original = triangles(model, blended);
		const optimized = triangles(model, opaque);

		expect(optimized).not.toEqual(original);
		expect(optimized.toSorted()).toEqual(original.toSorted());
		expect(triangles(model, morphed)).toEqual(original);
		expect(morphed.morphTargets[0].position).toHaveLength(quads * 4 * 3);
		expect(opaque.bounds).toEqual(blended.bounds);
		expect(opaque.vertexCount).toBe(quads * 4);
	});

	it('skips an already local index order and ignores candidates without a cache gain', () => {
		const vertices = new Float32Array(quads * 4 * VERTEX_FLOATS);
		const sequential = Uint32Array.from({ length: quads * 4 }, (_, i) => i);

		expect(optimizeVertexCache(vertices, sequential)).toBeUndefined();

		// Every triangle needs two unique vertices. The center must be evicted
		// once regardless of triangle order, so a reorder cannot improve it.
		const fan = Array.from({ length: quads }, (_, i) => [0, i * 2 + 1, i * 2 + 2]).flat();
		const indices = Uint32Array.from(fan);
		expect(optimizeVertexCache(vertices, indices)).toBeUndefined();
		expect([...indices]).toEqual(fan);
	});
});
