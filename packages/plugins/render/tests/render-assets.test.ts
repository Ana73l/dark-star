import { AssetManager } from '@dark-star/assets';
import {
	box, cubemap, geometry, material, mesh, model, panorama, sprite, spriteSheet, texture, unlit
} from '@dark-star/graphics';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { prepareModel } from '../src/graphics/frame';
import { takeMaskedMips } from '../src/graphics/masked-mips';
import { registerRenderAssets } from '../src/loaders/render-assets';
import { AlphaMode, IndexFormat, modelBytes, TextureFilter, VERTEX_FLOATS } from '../src/model';

const base = 'https://example.test/level/';
const supportsBlocks = () => false;

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('native render assets', () => {
	it('checks sky dimensions before publication and releases the sky independently of its images', async () => {
		using assets = new AssetManager(base);
		const release = vi.fn();
		const { skies } = registerRenderAssets(assets, vi.fn(), supportsBlocks, {
			releaseSky: release
		});
		const close = vi.fn();
		vi.stubGlobal('fetch', async (url: URL) => new Response(url.pathname));
		vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
			const path = await blob.text();
			const height = path.endsWith('small.png') ? 16 : 32;

			return { width: path.endsWith('wide.png') ? 64 : height, height, close };
		});

		const face = texture('face.png');
		const faces = {
			positiveX: face, negativeX: face, positiveY: face,
			negativeY: face, positiveZ: face, negativeZ: face
		};
		const ids = assets.register({
			invalid: panorama(face),
			mismatch: cubemap({ ...faces, positiveY: 'small.png' }),
			rectangle: cubemap({ ...faces, negativeX: 'wide.png' }),
			cube: cubemap(faces),
			front: sprite(face)
		});
		await assets.preload([ids.front, ids.cube]);
		await expect(assets.load(ids.invalid)).rejects.toThrow('2:1');
		for (const id of [ids.mismatch, ids.rectangle]) {
			await expect(assets.load(id)).rejects.toThrow('equally sized squares');
			expect(skies.get(id)).toBeUndefined();
		}

		const cube = skies.get(ids.cube)!;
		expect(cube.images[0]).toBe(cube.images[5]);
		close.mockClear();
		assets.unload(ids.cube);
		expect(release).toHaveBeenCalledWith(cube);
		expect(cube.released).toBe(true);
		expect(close).not.toHaveBeenCalled();
		assets.unload(ids.front);
		expect(close).toHaveBeenCalledOnce();
	});

	it('checks sheet extents after decoding and keeps the image live for the remaining frames', async () => {
		using assets = new AssetManager(base);
		const release = vi.fn();
		const { sprites } = registerRenderAssets(assets, vi.fn(), supportsBlocks, {
			releaseTexture: release
		});
		const image = { width: 32, height: 24, close: vi.fn() };
		const fetch = vi.fn(async () => new Response('image'));
		vi.stubGlobal('fetch', fetch);
		vi.stubGlobal('createImageBitmap', async () => image);

		const map = texture('actors.png');
		const sheet = spriteSheet(map, { frameWidth: 16, frameHeight: 8, pixelsPerUnit: 4 });
		const ids = await assets.preload({ full: sprite(map), last: sheet.frame(1, 2) });
		expect(sprites.get(ids.last)).toMatchObject({
			width: 4, height: 2, u: 0.5, v: 2 / 3, du: 0.5, dv: 1 / 3
		});
		expect(sprites.get(ids.full)).toMatchObject({ width: 32, height: 24, u: 0, v: 0, du: 1, dv: 1 });
		expect(sprites.get(ids.full)?.texture).toBe(sprites.get(ids.last)?.texture);
		const bad = assets.register({ x: sheet.frame(2, 0), y: sheet.frame(0, 3) });
		for (const id of [bad.x, bad.y]) {
			await expect(assets.load(id)).rejects.toThrow('Sprite region exceeds texture dimensions');
			expect(sprites.get(id)).toBeUndefined();
		}
		expect(fetch).toHaveBeenCalledOnce();
		assets.unload(ids.full);
		expect(release).not.toHaveBeenCalled();
		assets.unload(ids.last);
		expect(release).toHaveBeenCalledOnce();
		expect(image.close).toHaveBeenCalledOnce();
	});

	it('shares packed geometry across parts and models, preserving local transforms, shading and bounds', async () => {
		using assets = new AssetManager();
		const release = vi.fn();
		const { models } = registerRenderAssets(assets, release, supportsBlocks);
		const shape = box({ width: 2, depth: 4 });
		const paint = material({ color: [1, 0, 0], metallic: 0.6, roughness: 0.2 });
		const glass = unlit({ color: [0, 1, 1, 0.5], doubleSided: true });
		const pair = mesh()
			.add(shape.translate(3, 0, 0), paint)
			.add(shape.scale(-1, 2, 1).translate(-2, 0, 0), paint)
			.build();
		const single = mesh().add(shape, glass).build();
		const ids = await assets.preload({ pair, single });
		const a = models.get(ids.pair)!;
		const b = models.get(ids.single)!;

		expect(a.bounds).toEqual({ min: [-3, -1, -2], max: [4, 1, 2] });
		expect(a.nodes).toHaveLength(2);
		expect(a.meshes).toHaveLength(1);
		expect(a.buffers[0]).toBe(b.buffers[0]);
		expect(a.materials).toHaveLength(1);
		expect(a.materials[0]).toMatchObject({ metallic: 0.6, roughness: 0.2, unlit: false });
		expect(prepareModel(a).primitives.map((part) => part.winding)).toEqual([1, -1]);
		expect(prepareModel(b).primitives[0]).toMatchObject({
			blend: true,
			material: { unlit: true, doubleSided: true, alphaMode: AlphaMode.Blend }
		});

		const revision = models.revision;
		assets.unload(ids.pair);
		expect(release).toHaveBeenCalledOnce();
		expect(release).toHaveBeenCalledWith(a);
		expect(models.revision).toBeGreaterThan(revision);
		expect(models.get(ids.pair)).toBeUndefined();
		expect(models.get(ids.single)).toBe(b);

		await assets.load(ids.pair);
		expect(models.get(ids.pair)).not.toBe(a);
		expect(models.get(ids.pair)!.buffers[0]).toBe(b.buffers[0]);
	});

	it('packs custom indexed triangles, UV sets and vertex colors and generates missing lit normals', async () => {
		using assets = new AssetManager();
		const { models } = registerRenderAssets(assets, vi.fn(), supportsBlocks);
		const shape = geometry({
			positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0),
			indices: Uint32Array.of(0, 1, 2),
			uvs: Float32Array.of(0, 1, 1, 0, 0, 0),
			uvs2: Float32Array.of(0.5, 0.25, 0, 0, 0, 0),
			colors: Float32Array.of(1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1)
		});
		const descriptor = mesh().add(shape).add(shape, unlit()).build();
		const { id } = await assets.preload({ id: descriptor });
		const value = models.get(id)!;
		const [lit, flat] = prepareModel(value).primitives;
		const bytes = modelBytes(value, lit.geometry.vertices);

		expect(lit.geometry.indices).toBeUndefined();
		expect(flat.geometry.indices?.format).toBe(IndexFormat.Uint16);
		expect(lit.geometry.hasVertexColors).toBe(true);
		expect([...new Float32Array(bytes.buffer, bytes.byteOffset, VERTEX_FLOATS)]).toEqual([
			0, 0, 0, 0, 0, 1, 0, 1, 0.5, 0.25, 1, 0, 0, 1
		]);
	});

	it('resolves relative files, shares a texture across slots and closes it only after the last user', async () => {
		using assets = new AssetManager(base);
		const { models } = registerRenderAssets(assets, vi.fn(), supportsBlocks);
		const image = { close: vi.fn() };
		const fetch = vi.fn(async () => new Response('image'));
		vi.stubGlobal('fetch', fetch);
		vi.stubGlobal(
			'createImageBitmap',
			vi.fn(async () => image)
		);

		const map = texture('../paint.png?rev=2');
		const paint = material({
			baseColorTexture: map,
			normalTexture: map,
			metallicRoughnessTexture: map,
			occlusionTexture: map,
			emissiveTexture: map
		});
		const a = mesh().quad({}, paint).build();
		const b = mesh()
			.box({}, unlit({ baseColorTexture: map }))
			.build();
		const ids = await assets.preload({ a, b });

		expect(fetch).toHaveBeenCalledOnce();
		expect(fetch).toHaveBeenCalledWith(new URL('https://example.test/paint.png?rev=2'));
		const value = models.get(ids.a)!;

		expect(value.textures).toHaveLength(1);
		expect(value.textures[0].image).toBe(image);
		expect(
			prepareModel(value).primitives[0].textures.every((slot) => slot === value.textures[0])
		).toBe(true);

		assets.unload(ids.a);
		expect(image.close).not.toHaveBeenCalled();
		assets.unload(ids.b);
		expect(image.close).toHaveBeenCalledOnce();
	});

	it('prepares each shared glTF mask once before upload and can rebuild an evicted chain', async () => {
		using assets = new AssetManager(base);
		registerRenderAssets(assets, vi.fn(), supportsBlocks);
		const image = { width: 4, height: 4, close: vi.fn() } as ImageBitmap;
		const drawImage = vi.fn();
		vi.stubGlobal('OffscreenCanvas', class {
			public getContext() {
				return {
					drawImage,
					getImageData: () => ({ data: new Uint8ClampedArray(64).fill(255) })
				};
			}
		});
		vi.stubGlobal('createImageBitmap', async () => image);
		const mask = {
			alphaMode: 'MASK',
			pbrMetallicRoughness: { baseColorTexture: { index: 0 } }
		};
		vi.stubGlobal('fetch', async (url: URL) => url.pathname.endsWith('.png')
			? new Response('image')
			: Response.json({
				asset: { version: '2.0' },
				images: [{ uri: 'leaves.png' }],
				samplers: [{ minFilter: TextureFilter.LinearMipmapLinear }],
				textures: [{ source: 0, sampler: 0 }],
				materials: [mask, mask, { ...mask, alphaCutoff: 0.25 }]
			})
		);

		await assets.preload({ tree: model('tree.gltf') });
		expect(drawImage).toHaveBeenCalledTimes(2);
		expect(takeMaskedMips(image, 128)).toHaveLength(2);
		expect(takeMaskedMips(image, 64)).toHaveLength(2);
		expect(drawImage).toHaveBeenCalledTimes(2);
		expect(takeMaskedMips(image, 128)).toHaveLength(2);
		expect(drawImage).toHaveBeenCalledTimes(3);
	});

	it('handles imported and procedural levels in one catalog with stable IDs across reloads', async () => {
		using assets = new AssetManager(base);
		const release = vi.fn();
		const { models, lods } = registerRenderAssets(assets, release, supportsBlocks);
		const fetch = vi.fn(async () => Response.json({ asset: { version: '2.0' } }));
		vi.stubGlobal('fetch', fetch);

		const distant = mesh().box().build();
		const file = model('low.gltf');
		const near = mesh()
			.sphere()
			.lods({ distance: 4, model: file }, { distance: 10, model: distant })
			.build();
		const imported = model('high.gltf').lods({ maxProjectedDiameter: 32, model: distant });
		const ids = assets.register({ near, imported, file, distant, url: 'old.gltf' });

		await assets.preload([ids.near, ids.imported, ids.url]);

		expect(fetch).toHaveBeenCalledWith(new URL('low.gltf', base));
		expect(fetch).toHaveBeenCalledTimes(3);
		expect(models.get(ids.url)).toBeDefined();
		expect(lods.get(ids.near)).toEqual({
			projected: false,
			levels: [
				{ threshold: 16, asset: ids.file },
				{ threshold: 100, asset: ids.distant }
			]
		});
		expect(lods.get(ids.imported)).toEqual({
			projected: true,
			levels: [{ threshold: 32, asset: ids.distant }]
		});

		assets.unload(ids.near);
		expect(lods.get(ids.near)).toBeUndefined();
		expect(models.get(ids.file)).toBeUndefined();
		expect(models.get(ids.distant)).toBeDefined();

		await assets.load(ids.near);
		expect(lods.get(ids.near)?.levels[0].asset).toBe(ids.file);
		assets.unload(ids.near);
		assets.unload(ids.imported);
		expect(models.get(ids.distant)).toBeUndefined();
	});

	it('rejects a failed texture dependency without publishing the mesh and retries under the same ID', async () => {
		using assets = new AssetManager(base);
		const { models } = registerRenderAssets(assets, vi.fn(), supportsBlocks);
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(new Response(null, { status: 404 }))
			.mockResolvedValueOnce(new Response('image'));
		vi.stubGlobal('fetch', fetch);
		vi.stubGlobal(
			'createImageBitmap',
			vi.fn(async () => ({ close: vi.fn() }))
		);

		const paint = unlit({ baseColorTexture: texture('missing.png') });
		const { id } = assets.register({ id: mesh().box({}, paint).build() });

		await expect(assets.load(id)).rejects.toThrow('404');
		expect(models.get(id)).toBeUndefined();
		await assets.load(id);
		expect(models.get(id)).toBeDefined();
		expect(fetch).toHaveBeenCalledTimes(2);
	});
});
