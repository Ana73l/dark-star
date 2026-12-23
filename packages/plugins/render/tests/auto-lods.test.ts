import { AssetManager } from '@dark-star/assets';
import { mesh, model, unlit } from '@dark-star/graphics';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { prepareModel } from '../src/graphics/frame';
import { generateLods } from '../src/loaders/auto-lods';
import { registerRenderAssets } from '../src/loaders/render-assets';
import { IndexFormat, modelBytes, VERTEX_FLOATS, type ModelAsset } from '../src/model';

const vertexRows = (asset: ModelAsset): string[] => {
	const primitive = asset.meshes[0].primitives[0];
	const bytes = modelBytes(asset, primitive.vertices);
	const data = new Float32Array(
		bytes.buffer,
		bytes.byteOffset,
		primitive.vertexCount * VERTEX_FLOATS
	);

	return Array.from({ length: primitive.vertexCount }, (_, row) =>
		data.subarray(row * VERTEX_FLOATS, (row + 1) * VERTEX_FLOATS).join(',')
	);
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('automatic levels of detail', () => {
	it('compacts rigid geometry while preserving its attributes, materials and unchanged parts', async () => {
		using assets = new AssetManager();
		const release = vi.fn();
		const { models, lods } = registerRenderAssets(assets, release, () => false);
		const descriptor = mesh().sphere().quad({}, unlit()).autoLods().build();
		const { shape } = await assets.preload({ shape: descriptor });
		const source = models.get(shape)!;
		const original = new Set(vertexRows(source));
		const config = lods.get(shape)!;
		expect(config.projected).toBe(true);
		expect(config.levels.map(({ threshold }) => threshold)).toEqual([128, 48, 16]);

		let previous = source.meshes[0].primitives[0].indices!.count;
		const unchanged = prepareModel(source).primitives[1].geometry;
		for (const { asset } of config.levels) {
			if (typeof asset === 'number') {
				throw new Error('Generated levels must belong to their base model');
			}

			expect(asset.nodes).toBe(source.nodes);
			expect(asset.bounds).toBe(source.bounds);
			expect(asset.materials).toBe(source.materials);
			const [sphere, quad] = prepareModel(asset).primitives;
			expect(quad.geometry).toBe(unchanged);
			const { indices, vertexCount } = sphere.geometry;
			expect(indices!.count).toBeLessThan(previous);
			expect(indices!.count % 3).toBe(0);
			expect(indices!.format).toBe(IndexFormat.Uint16);
			const bytes = modelBytes(asset, indices!.data);
			const referenced = new Uint16Array(bytes.buffer, bytes.byteOffset, indices!.count);
			expect(referenced.every((index) => index < vertexCount)).toBe(true);
			expect(new Set(referenced).size).toBe(vertexCount);
			expect(vertexRows(asset).every((row) => original.has(row))).toBe(true);
			previous = indices!.count;
		}

		await assets.load(shape);
		expect(lods.get(shape)).toBe(config);
		assets.unload(shape);
		expect(lods.get(shape)).toBeUndefined();
		expect(release.mock.calls.map(([asset]) => asset)).toEqual([
			...config.levels.map(({ asset }) => asset),
			source
		]);
		await assets.load(shape);
		expect(lods.get(shape)?.levels[0].asset).not.toBe(config.levels[0].asset);
	});

	it('welds matching corners of non-indexed glTF triangles and keeps the open border', async () => {
		using assets = new AssetManager('https://example.test/');
		const { models, lods } = registerRenderAssets(assets, vi.fn(), () => false);
		const vertices: number[] = [];
		const size = 8;
		for (let y = 0; y < size; y++) {
			for (let x = 0; x < size; x++) {
				vertices.push(x, y, 0, x + 1, y, 0, x, y + 1, 0);
				vertices.push(x + 1, y, 0, x + 1, y + 1, 0, x, y + 1, 0);
			}
		}
		const positions = new Float32Array(vertices);
		const { byteLength } = positions;
		const gltf = {
			asset: { version: '2.0' },
			scene: 0,
			scenes: [{ nodes: [0] }],
			nodes: [{ mesh: 0 }],
			meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
			buffers: [{ uri: 'plane.bin', byteLength }],
			bufferViews: [{ buffer: 0, byteLength }],
			accessors: [
				{ bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3' }
			]
		};
		vi.stubGlobal('fetch', async (url: URL) =>
			String(url).endsWith('.gltf') ? Response.json(gltf) : new Response(positions.buffer)
		);

		const plane = model('plane.gltf').autoLods({ distance: 25, ratio: 0.5 });
		const { surface } = await assets.preload({ surface: plane });
		const config = lods.get(surface)!;
		expect(config.projected).toBe(false);
		const [{ threshold, asset }] = config.levels;
		expect(threshold).toBe(25 ** 2);
		if (typeof asset === 'number') {
			throw new Error('Expected generated geometry');
		}

		expect(models.get(surface)!.meshes[0].primitives[0].indices).toBeUndefined();
		expect(asset.meshes[0].primitives[0].indices!.count).toBeLessThan(positions.length / 3);
		const border = vertexRows(asset).filter((row) => {
			const [x, y] = row.split(',').map(Number);
			return x === 0 || y === 0 || x === size || y === size;
		});
		expect(border).toHaveLength(size * 4);
	});

	it('omits redundant levels and leaves skinned and morph target streams intact', async () => {
		using assets = new AssetManager();
		const { models, lods } = registerRenderAssets(assets, vi.fn(), () => false);
		const ids = await assets.preload({
			quad: mesh().quad().autoLods().build(),
			sphere: mesh().sphere().build()
		});
		expect(lods.get(ids.quad)).toBeUndefined();
		expect(lods.get(ids.sphere)).toBeUndefined();

		const source = models.get(ids.sphere)!;
		const geometry = source.meshes[0].primitives[0];
		const primitives = [
			{ ...geometry, joints: new Uint16Array(geometry.vertexCount * 4) },
			{
				...geometry,
				morphTargets: [{ position: new Float32Array(geometry.vertexCount * 3) }]
			}
		];
		const levels = await generateLods({ ...source, meshes: [{ primitives }] }, [
			{ distance: 10, ratio: 0.5 }
		]);
		expect(levels).toEqual([]);
	});
});
