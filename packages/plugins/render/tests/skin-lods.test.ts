import { AssetManager } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';
import { model } from '@dark-star/graphics';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { modelAnimations, type BakedBones } from '../src/animation/baked-bones';
import { prepareModel } from '../src/graphics/frame';
import { generateLods } from '../src/loaders/auto-lods';
import { registerRenderAssets } from '../src/loaders/render-assets';
import { meshPalettes, skinAttributes } from '../src/loaders/skin-lods';
import { IndexFormat, modelBytes, VERTEX_FLOATS, type ModelAsset } from '../src/model';

const SIZE = 16;
const JOINT_COUNT = 512;
const LAST_JOINT = JOINT_COUNT - 1;

// A flat sheet has no geometric crease until the last joint lifts its center.
// The mesh uses the second skin, with a different palette ahead of it.
const sheet = (seam = false, reuseMesh = false) => {
	const positions: number[] = [];
	const joints: number[] = [];
	const weights: number[] = [];
	const colors: number[] = [];
	const uv: number[] = [];

	const corner = (x: number, y: number, right: boolean) => {
		const lift = 1 - Math.abs((2 * x) / SIZE - 1);
		const joint = seam && right ? LAST_JOINT - 1 : LAST_JOINT;

		positions.push(x, y, 0);
		joints.push(joint, y, x, 0);
		weights.push(lift, (1 - lift) / 2, (1 - lift) / 4, (1 - lift) / 4);
		colors.push(x / SIZE, y / SIZE, 1, 1);
		uv.push(y / SIZE, x / SIZE);
	};

	for (let y = 0; y < SIZE; y++) {
		for (let x = 0; x < SIZE; x++) {
			const right = x >= SIZE / 2;
			corner(x, y, right);
			corner(x + 1, y, right);
			corner(x, y + 1, right);
			corner(x + 1, y, right);
			corner(x + 1, y + 1, right);
			corner(x, y + 1, right);
		}
	}

	const arrays = [
		Float32Array.from(positions),
		Uint16Array.from(joints),
		Float32Array.from(weights),
		Float32Array.from(colors),
		Float32Array.from(uv),
		Float32Array.of(0, 0.5, 1),
		Float32Array.of(0, 0, 0, 0, 0, SIZE, 0, 0, 0)
	];
	const binary = new Uint8Array(arrays.reduce((n, a) => n + a.byteLength, 0));
	let offset = 0;
	const bufferViews = arrays.map(({ buffer, byteLength }) => {
		const byteOffset = offset;
		binary.set(new Uint8Array(buffer), offset);
		offset += byteLength;

		return { buffer: 0, byteOffset, byteLength };
	});
	const count = positions.length / 3;
	const skeleton = Array.from({ length: JOINT_COUNT }, (_, index) => index + 1);
	const nodes = [{ mesh: 0, skin: 1 }, ...skeleton.map(() => ({}))];
	const skins = [{ joints: [1] }, { joints: skeleton }];
	if (reuseMesh) {
		skins.push({ joints: skeleton.slice().reverse() });
		nodes.push({ mesh: 0, skin: 2 }, { mesh: 0, skin: 1 });
	}

	const document = {
		asset: { version: '2.0' },
		buffers: [{ uri: 'sheet.bin', byteLength: binary.byteLength }],
		bufferViews,
		accessors: [
			{ bufferView: 0, componentType: 5126, count, type: 'VEC3' },
			{ bufferView: 1, componentType: 5123, count, type: 'VEC4' },
			{ bufferView: 2, componentType: 5126, count, type: 'VEC4' },
			{ bufferView: 3, componentType: 5126, count, type: 'VEC4' },
			{ bufferView: 4, componentType: 5126, count, type: 'VEC2' },
			{ bufferView: 5, componentType: 5126, count: 3, type: 'SCALAR' },
			{ bufferView: 6, componentType: 5126, count: 3, type: 'VEC3' }
		],
		nodes,
		skins,
		meshes: [
			{
				primitives: [
					{
						attributes: {
							POSITION: 0,
							JOINTS_0: 1,
							WEIGHTS_0: 2,
							COLOR_0: 3,
							TEXCOORD_1: 4
						}
					}
				]
			}
		],
		animations: [
			{
				name: 'Fold',
				samplers: [{ input: 5, output: 6 }],
				channels: [{ sampler: 0, target: { node: JOINT_COUNT, path: 'translation' } }]
			}
		]
	};

	vi.stubGlobal('fetch', async (url: URL) =>
		String(url).endsWith('.gltf') ? Response.json(document) : new Response(binary.buffer)
	);
};

const vertices = (asset: ModelAsset) => {
	const primitive = asset.meshes[0].primitives[0];
	const data = modelBytes(asset, primitive.vertices);

	return new Float32Array(data.buffer, data.byteOffset, primitive.vertexCount * VERTEX_FLOATS);
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('motion attributes', () => {
	it('selects up to four distinct displacements and ignores uniform translation', () => {
		const vertices = new Float32Array(2 * VERTEX_FLOATS);
		vertices[VERTEX_FLOATS] = 2;
		const skin = {
			joints: Uint16Array.of(0, 0, 0, 0, 1, 0, 0, 0),
			weights: Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0)
		};
		const frameCount = 2047;
		const stride = 6;
		const bounds = { min: [0, 0, 0], max: [2, 0, 0] } as const;
		const clip = { name: 'Walk', duration: 1, tracks: [] };
		const samples = new Float32Array((frameCount + 1) * stride * 4);
		const animation: BakedBones = {
			samples,
			width: 128,
			height: samples.length / (4 * 128),
			rowShift: 7,
			nodeOffsets: new Uint32Array(1),
			clips: new Map([[clip, { offset: stride, stride, frameCount, bounds }]]),
			bounds
		};
		const offsets = new Set([0]);
		for (let frame = 0; frame <= frameCount; frame++) {
			const transform = [1, 0, 0, frame, 0, 1, 0, 0, 0, 0, 1, 0];
			const at = frame * stride * 4;
			samples.set(transform, at);
			samples.set(transform, at + transform.length);
		}

		expect(skinAttributes(vertices, skin, animation, offsets)).toBeUndefined();

		// Only the very last frame bends. It must survive candidate subsampling.
		samples[samples.length - 1] = 4;
		const bend = skinAttributes(vertices, skin, animation, offsets)!;
		expect(bend.stride).toBe(8);
		expect(bend.attributes[bend.attributes.length - 1]).toBe(2);
		expect(bend.weight).toBe(4);

		for (let frame = 1; frame < frameCount; frame++) {
			samples[(frame + 1) * stride * 4 - 1] = frame % 8;
		}

		const walk = skinAttributes(vertices, skin, animation, offsets)!;
		expect(walk.stride).toBe(5 + 4 * 3);
		expect(walk.weight).toBe(2);
		const motion = walk.attributes.slice(walk.stride + walk.appearance);
		expect(motion[2]).toBe(3.5);
		expect(new Set([motion[2], motion[5], motion[8], motion[11]]).size).toBe(4);
	});
});

describe('automatic levels for skinned models', () => {
	it('keeps bending vertices, appearance and all four influences in the final fetch order', async () => {
		sheet();
		using assets = new AssetManager('https://example.test/');
		vi.stubGlobal('WebAssembly', undefined);
		const release = vi.fn();
		const { models, lods } = registerRenderAssets(assets, release, () => false);
		const { actor } = await assets.preload({
			actor: model('sheet.gltf').autoLods().bakeBones({ fps: 2 }).clips({ fold: 'Fold' })
		});
		const source = models.get(actor.asset)!;
		const atlas = modelAnimations.get(source)!;
		const levels = lods.get(actor.asset)!.levels;

		expect(atlas.nodeOffsets[0]).toBe(3);
		expect(levels.length).toBeGreaterThan(0);
		expect(source.meshes[0].primitives[0].indices).toBeUndefined();
		let previous = source.meshes[0].primitives[0].vertexCount;

		for (const { asset } of levels) {
			assert(typeof asset !== 'number', 'Expected generated geometry');

			expect(modelAnimations.get(asset)).toBe(atlas);
			expect(asset.nodes).toBe(source.nodes);
			expect(asset.skins).toBe(source.skins);
			expect(asset.bounds).toBe(source.bounds);
			expect(prepareModel(asset).primitives[0].skinned).toBe(true);

			const data = vertices(asset);
			const { vertexCount, joints, weights, indices } = asset.meshes[0].primitives[0];
			expect(joints).toHaveLength(vertexCount * 4);
			expect(weights).toHaveLength(vertexCount * 4);
			expect(indices!.count).toBeLessThan(previous);
			expect(indices!.format).toBe(IndexFormat.Uint16);
			const bytes = modelBytes(asset, indices!.data);
			const order = new Uint16Array(bytes.buffer, bytes.byteOffset, indices!.count);
			expect(new Set(order).size).toBe(vertexCount);
			expect(order.every((index) => index < vertexCount)).toBe(true);
			previous = indices!.count;

			for (let row = 0; row < vertexCount; row++) {
				const at = row * VERTEX_FLOATS;
				const x = data[at];
				const y = data[at + 1];
				const lift = 1 - Math.abs((2 * x) / SIZE - 1);

				expect([...data.subarray(at + 8, at + 14)]).toEqual([
					y / SIZE,
					x / SIZE,
					x / SIZE,
					y / SIZE,
					1,
					1
				]);
				expect([...joints!.subarray(row * 4, row * 4 + 4)]).toEqual([LAST_JOINT, y, x, 0]);
				expect([...weights!.subarray(row * 4, row * 4 + 4)]).toEqual([
					lift,
					(1 - lift) / 2,
					(1 - lift) / 4,
					(1 - lift) / 4
				]);
			}

			// A triangle spanning the ridge would flatten it during playback.
			for (let i = 0; i < order.length; i += 3) {
				const xs = Array.from(order.subarray(i, i + 3), (row) => data[row * VERTEX_FLOATS]);
				expect(Math.min(...xs) < SIZE / 2 && Math.max(...xs) > SIZE / 2).toBe(false);
			}
		}

		assets.unload(actor.clips.fold);
		assets.unload(actor.asset);
		expect(release.mock.calls.map(([asset]) => asset)).toEqual([
			...levels.map(({ asset }) => asset),
			source
		]);
	});

	it('considers each active skin once when multiple nodes share a mesh', async () => {
		sheet(false, true);
		using assets = new AssetManager('https://example.test/');
		const { models, lods } = registerRenderAssets(assets, vi.fn(), () => false);
		const { actor } = await assets.preload({
			actor: model('sheet.gltf').autoLods().clips({ fold: 'Fold' })
		});
		const source = models.get(actor.asset)!;
		const atlas = modelAnimations.get(source)!;

		expect(meshPalettes(source, atlas).get(0)).toEqual(new Set([12, (1 + JOINT_COUNT) * 12]));
		const level = lods.get(actor.asset)!.levels[0].asset;
		assert(typeof level !== 'number', 'Expected generated geometry');
		expect(prepareModel(level).primitives.filter((part) => part.skinned)).toHaveLength(3);
	});

	it('preserves both sides of coincident seams that move apart at a distance', async () => {
		sheet(true);
		using assets = new AssetManager('https://example.test/');
		const { lods } = registerRenderAssets(assets, vi.fn(), () => false);
		const { actor } = await assets.preload({
			actor: model('sheet.gltf')
				.autoLods({ maxProjectedDiameter: 16, ratio: 0.1 })
				.clips({ fold: 'Fold' })
		});
		const asset = lods.get(actor.asset)!.levels[0].asset as ModelAsset;
		const data = vertices(asset);
		const { joints, vertexCount } = asset.meshes[0].primitives[0];
		const seam = new Set<string>();

		for (let row = 0; row < vertexCount; row++) {
			const at = row * VERTEX_FLOATS;
			if (data[at] === SIZE / 2) {
				seam.add(data[at + 1] + '/' + joints![row * 4]);
			}
		}

		for (let y = 0; y <= SIZE; y++) {
			expect(seam.has(y + '/' + LAST_JOINT)).toBe(true);
			expect(seam.has(y + '/' + (LAST_JOINT - 1))).toBe(true);
		}
	});

	it('retains the original surface when the requested animation is absent', async () => {
		sheet();
		using assets = new AssetManager('https://example.test/');
		const { models, lods } = registerRenderAssets(assets, vi.fn(), () => false);
		const { actor } = await assets.preload({
			actor: model('sheet.gltf').autoLods().clips({ missing: 'Missing' })
		});

		expect(lods.get(actor.asset)).toBeUndefined();
		expect(models.get(actor.asset)!.meshes[0].primitives[0].joints).toContain(LAST_JOINT);
	});

	it('reuses distance levels and skips morph streams even with an active bake', async () => {
		sheet();
		using assets = new AssetManager('https://example.test/');
		const { models, lods } = registerRenderAssets(assets, vi.fn(), () => false);
		const { actor } = await assets.preload({
			actor: model('sheet.gltf')
				.autoLods({ distance: 25, ratio: 0.2 })
				.clips({ fold: 'Fold' })
		});

		expect(lods.get(actor.asset)!.levels[0].threshold).toBe(625);
		const source = models.get(actor.asset)!;
		const original = source.meshes[0].primitives[0];
		const primitive = {
			...original,
			morphTargets: [{ position: new Float32Array(original.vertexCount * 3) }]
		};
		const modified = { ...source, meshes: [{ primitives: [primitive] }] };
		modelAnimations.set(modified, modelAnimations.get(source)!);

		expect(generateLods(modified, [{ distance: 25, ratio: 0.2 }])).toEqual([]);
	});
});
