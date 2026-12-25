import { AssetManager } from '@dark-star/assets';
import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld, EntityCommands, query, read, write } from '@dark-star/ecs';
import { Animation, geometry, Graphics, mesh, Mesh, model, unlit } from '@dark-star/graphics';
import { describe, expect, it, vi } from 'vitest';

import { AnimationClips, Render } from '../src';
import { bakeBones, modelAnimations } from '../src/animation/baked-bones';
import { createBatch, InstanceWinding, TRANSLATION_VARIANT } from '../src/graphics/frame';
import {
	MeshAttribute,
	meshPreparation,
	meshShader,
	packVertices,
	SkinLayout,
	vertexLayout
} from '../src/graphics/mesh-layout';
import { GltfLoader } from '../src/loaders/gltf/gltf-loader';
import { registerRenderAssets } from '../src/loaders/render-assets';
import { MATRIX_FLOATS } from '../src/matrix';
import { IndexFormat, modelBytes, VERTEX_FLOATS } from '../src/model';

const exampleGlb = (unlit = false): ArrayBuffer => {
	const binary = new ArrayBuffer(100);
	const floats = new Float32Array(binary, 0, 15);
	floats.set([-1, -1, 0, 0, 0, 1, -1, 0, 1, 0, 0, 1, 0, 0.5, 1]);
	new Uint16Array(binary, 60, 3).set([0, 1, 2]);
	new Float32Array(binary, 68, 8).set([0, 2, 0, 0, 0, 1, 2, 3]);

	const json = new TextEncoder().encode(
		JSON.stringify({
			asset: { version: '2.0' },
			scene: 0,
			scenes: [{ nodes: [0] }],
			nodes: [{ translation: [3, 0, 0], children: [1, 2] }, { mesh: 0 }, { mesh: 1 }],
			buffers: [{ byteLength: binary.byteLength }],
			bufferViews: [
				{ buffer: 0, byteLength: 60, byteStride: 20 },
				{ buffer: 0, byteOffset: 60, byteLength: 6 },
				{ buffer: 0, byteOffset: 68, byteLength: 8 },
				{ buffer: 0, byteOffset: 76, byteLength: 24 }
			],
			accessors: [
				{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
				{ bufferView: 0, byteOffset: 12, componentType: 5126, count: 3, type: 'VEC2' },
				{ bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
				{ bufferView: 2, componentType: 5126, count: 2, type: 'SCALAR' },
				{ bufferView: 3, componentType: 5126, count: 2, type: 'VEC3' }
			],
			animations: [
				{
					name: 'Walk',
					samplers: [{ input: 3, output: 4 }],
					channels: [{ sampler: 0, target: { node: 1, path: 'translation' } }]
				}
			],
			meshes: [
				{
					primitives: [
						{
							attributes: { POSITION: 0, TEXCOORD_0: 1 },
							indices: 2,
							material: unlit ? 1 : undefined
						}
					]
				},
				{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }
			],
			materials: [{ alphaMode: 'BLEND' }, { extensions: { KHR_materials_unlit: {} } }]
		})
	);
	const jsonSize = (json.length + 3) & ~3;
	const contents = new ArrayBuffer(28 + jsonSize + binary.byteLength);
	const header = new DataView(contents);
	header.setUint32(0, 0x4654_6c67, true);
	header.setUint32(4, 2, true);
	header.setUint32(8, contents.byteLength, true);
	header.setUint32(12, jsonSize, true);
	header.setUint32(16, 0x4e4f_534a, true);
	const bytes = new Uint8Array(contents);
	bytes.fill(0x20, 20, 20 + jsonSize);
	bytes.set(json, 20);
	header.setUint32(20 + jsonSize, binary.byteLength, true);
	header.setUint32(24 + jsonSize, 0x004e_4942, true);
	bytes.set(new Uint8Array(binary), 28 + jsonSize);

	return contents;
};

describe('native model loading', () => {
	it.each([
		['unknown', 'LINEAR', 'SCALAR', 'VEC3', /animation channel/],
		['translation', 'unknown', 'SCALAR', 'VEC3', /interpolation/],
		['scale', 'STEP', 'VEC2', 'VEC3', /animation times/],
		['rotation', 'LINEAR', 'SCALAR', 'VEC3', /animation output type/]
	] as const)(
		'rejects invalid animation data for %s with %s interpolation',
		async (path, interpolation, input, output, error) => {
			const document = {
				asset: { version: '2.0' },
				nodes: [{}],
				accessors: [
					{ componentType: 5126, count: 1, type: input },
					{ componentType: 5126, count: 1, type: output }
				],
				animations: [
					{
						samplers: [{ input: 0, output: 1, interpolation }],
						channels: [{ sampler: 0, target: { node: 0, path } }]
					}
				]
			};
			const fetch = vi
				.spyOn(globalThis, 'fetch')
				.mockResolvedValueOnce(Response.json(document));

			try {
				const load = new GltfLoader().load(new URL('https://example.test/invalid.gltf'));
				await expect(load).rejects.toThrow(error);
			} finally {
				fetch.mockRestore();
			}
		}
	);

	it('resolves model clips once by exact name and keeps unknown selections inactive', async () => {
		const fetch = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(new Response(exampleGlb()));

		try {
			await using world = await createWorld()
				.addPlugin(AssetsPlugin)
				.addPlugin(Graphics)
				.addPlugin(Render())
				.build();

			const archer = model('https://example.test/archer.glb').clips({
				walk: 'Walk',
				missing: 'walk'
			});
			const ids = await world.execute(
				[write(Assets), EntityCommands],
				async (assets, commands) => {
					const { archer: ids } = await assets.preload({ archer });
					commands.spawn(2, [Mesh, Animation], (mesh, animation, index) => {
						mesh.asset = ids.asset;
						animation.clip = index === 0 ? ids.clips.walk : ids.clips.missing;
					});

					return ids;
				}
			);

			await world.tick(0.5);
			const clips = world.resources.get(AnimationClips);
			expect(fetch).toHaveBeenCalledTimes(1);
			expect(clips.owner(ids.clips.walk)).toBe(ids.asset);
			expect(clips.duration(ids.clips.walk)).toBe(2);
			expect(clips.has(ids.clips.missing)).toBe(false);

			const [[, state]] = query().with(Animation).select(read(Animation)).resolve(world);
			expect(state.activeClip[0]).toBe(ids.clips.walk);
			expect(state.startTime[0]).toBe(0.5);
			expect(state.activeClip[1]).toBe(0);
		} finally {
			fetch.mockRestore();
		}
	});

	it('shares the imported rig and keeps clip bounds separate from authored bounds', async () => {
		using assets = new AssetManager('https://example.test/');
		const { models, modelClips } = registerRenderAssets(assets, vi.fn(), () => false);
		const fetch = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(new Response(exampleGlb()));

		try {
			const { hero } = await assets.preload({
				hero: model('hero.glb')
					.bakeBones({ fps: 1.25 })
					.clips({ walk: 'Walk', stroll: 'Walk', absent: 'Run' })
			});
			const { rig, clip, bounds } = modelClips.get(hero.clips.walk)!;
			const pose = rig.createPose();
			pose.evaluate(clip, 1);

			expect(rig.model).toBe(models.get(hero.asset));
			expect(modelClips.get(hero.clips.absent)).toBeUndefined();
			const offset = MATRIX_FLOATS + 12;
			expect([...pose.nodeMatrices.subarray(offset, offset + 3)]).toEqual([3.5, 1, 1.5]);
			expect(rig.model.bounds).toEqual({ min: [2, -1, 0], max: [4, 1, 0] });
			expect(bounds.min[0]).toBeCloseTo(2);
			expect(bounds.max[0]).toBeCloseTo(5);
			expect(bounds.max[1]).toBeCloseTo(3);
			expect(bounds.max[2]).toBeCloseTo(3);

			const atlas = modelAnimations.get(rig.model)!;
			const baked = atlas.clips.get(clip)!;
			expect(atlas.clips.size).toBe(1);
			expect(modelClips.get(hero.clips.stroll)?.baked).toBe(baked);
			expect(baked).toMatchObject({ offset: 6, stride: 6, frameCount: 4 });
			expect(1 << atlas.rowShift).toBe(atlas.width);
			expect(atlas.bounds.max[2]).toBeCloseTo(3);
			expect(atlas.samples.length).toBe(atlas.width * atlas.height * 4);
			expect(atlas.samples[3]).toBe(3);
			const end = (baked.offset + (baked.frameCount - 1) * baked.stride) * 4;
			expect([...atlas.samples.subarray(end, end + 12)]).toEqual([
				1, 0, 0, 4,
				0, 1, 0, 2,
				0, 0, 1, 3
			]);
			expect(() => bakeBones(rig.model, ['Walk'], Number.MAX_VALUE)).toThrow('atlas capacity');
		} finally {
			fetch.mockRestore();
		}
	});

	it('loads two clips on one skin and supplies identity inverse binds when omitted', async () => {
		using assets = new AssetManager('https://example.test/');
		const { modelClips } = registerRenderAssets(assets, vi.fn(), () => false);
		const data = new Uint8Array(92);
		const positions = new Float32Array(data.buffer, 0, 9);
		const times = new Float32Array(data.buffer, 36, 2);
		const translations = new Float32Array(data.buffer, 44, 6);

		positions.set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
		times.set([0, 1]);
		translations.set([0, 0, 0, 2, 0, 0]);
		data.set([255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0], 80);

		const document = {
			asset: { version: '2.0' },
			nodes: [
				{ mesh: 0, skin: 0 },
				{},
				{ children: [1], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] },
				{}
			],
			skins: [{ joints: [1] }],
			meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 3, WEIGHTS_0: 4 } }] }],
			buffers: [{ uri: 'model.bin', byteLength: data.byteLength }],
			bufferViews: [
				{ buffer: 0, byteLength: 36 },
				{ buffer: 0, byteOffset: 36, byteLength: 8 },
				{ buffer: 0, byteOffset: 44, byteLength: 24 },
				{ buffer: 0, byteOffset: 68, byteLength: 12 },
				{ buffer: 0, byteOffset: 80, byteLength: 12 }
			],
			accessors: [
				{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
				{ bufferView: 1, componentType: 5126, count: 2, type: 'SCALAR' },
				{ bufferView: 2, componentType: 5126, count: 2, type: 'VEC3' },
				{ bufferView: 3, componentType: 5121, count: 3, type: 'VEC4' },
				{ bufferView: 4, componentType: 5121, count: 3, type: 'VEC4', normalized: true }
			],
			animations: ['STEP', 'LINEAR'].map((interpolation) => ({
				name: interpolation,
				samplers: [
					{ input: 1, output: 2, interpolation },
					{ input: 1, output: 2 }
				],
				channels: [
					{ sampler: 0, target: { node: 1, path: 'translation' } },
					{ sampler: 1, target: { node: 3, path: 'translation' } }
				]
			}))
		};
		const fetch = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(Response.json(document))
			.mockResolvedValueOnce(new Response(data));

		try {
			const { hero } = await assets.preload({
				hero: model('model.gltf').clips({ step: 'STEP', move: 'LINEAR' })
			});
			const step = modelClips.get(hero.clips.step)!;
			const move = modelClips.get(hero.clips.move)!;
			expect(step.rig).toBe(move.rig);
			expect(step.rig.timelines(step.clip)).toHaveLength(1);
			expect(step.rig.timelines(step.clip)[0].tracks).toHaveLength(2);
			const pose = move.rig.createPose();
			pose.evaluate(step.clip, 0.5);
			expect(pose.palettes[0][13]).toBe(0);
			expect(pose.nodeMatrices[3 * MATRIX_FLOATS + 12]).toBeCloseTo(1);
			pose.evaluate(move.clip, 0.5);
			expect(pose.palettes[0][13]).toBeCloseTo(1);
			expect(move.bounds.min[0]).toBeCloseTo(-1);
			expect(move.bounds.max[1]).toBeCloseTo(3);

			const atlas = modelAnimations.get(step.rig.model)!;
			expect(1 << atlas.rowShift).toBe(atlas.width);
			const { times, offset, stride, frameCount } = step.baked!;
			expect(move.baked?.times).toBeUndefined();
			expect(times?.slice(-2)).toEqual(Float64Array.of(1, 1));
			const jump = offset + (frameCount - 1) * stride;
			expect(atlas.samples[(jump - stride) * 4 + 7]).toBe(0);
			expect(atlas.samples[jump * 4 + 7]).toBeCloseTo(2);
		} finally {
			fetch.mockRestore();
		}
	});

	it('prepares matching GPU inputs for an imported and a generated triangle', async () => {
		using assets = new AssetManager('https://example.test/');
		const { models } = registerRenderAssets(assets, vi.fn(), () => false);
		const triangle = geometry({
			positions: Float32Array.of(-1, -1, 0, 1, -1, 0, 0, 1, 0),
			uvs: Float32Array.of(0, 0, 1, 0, 0.5, 1),
			indices: Uint16Array.of(0, 1, 2)
		});
		const fetch = vi.spyOn(globalThis, 'fetch');

		try {
			for (const flat of [false, true]) {
				fetch.mockResolvedValueOnce(new Response(exampleGlb(flat)));
				const generated = mesh()
					.add(triangle.translate(3, 0, 0), flat ? unlit() : undefined)
					.build();
				const ids = await assets.preload({ generated, imported: model('triangle.glb') });
				const a = models.get(ids.generated)!;
				const b = models.get(ids.imported)!;
				const left = createBatch(a).primitives[0];
				const right = createBatch(b).primitives[0];

				expect(a.bounds).toEqual(b.bounds);
				expect(modelBytes(a, left.geometry.vertices)).toEqual(
					modelBytes(b, right.geometry.vertices)
				);
				expect(left.geometry.indices).toEqual(right.geometry.indices);
				expect(meshPreparation(left)).toEqual(meshPreparation(right));
			}
		} finally {
			fetch.mockRestore();
		}
	});

	it.each([
		[SkinLayout.Single, [0, 0, 0, 3], [511, 0], []],
		[SkinLayout.Dual, [0, 1, 0, 3], [7, 511], [0.25, 0.75]],
		[SkinLayout.Full, [0, 1, 2, 1], [7, 300, 511, 0], [0.25, 0.5, 0.25, 0]],
		[SkinLayout.Full, [1, 1, 1, 1], [5, 7, 300, 511], [0.25, 0.25, 0.25, 0.25]]
	] as const)(
		'packs skin layout %i without dropping sparse joint slots',
		async (layout, row, ids, normalized) => {
			const fetch = vi
				.spyOn(globalThis, 'fetch')
				.mockResolvedValue(new Response(exampleGlb()));

			try {
				const model = await new GltfLoader().load(new URL('https://example.com/actor.glb'));
				const source = createBatch(model).primitives[0];
				const joints = Uint16Array.of(0, 0, 4, 0, 5, 7, 300, 511, 1000, 0, 0, 0);
				const weights = Float32Array.of(0, 0, 1, 0, ...row, 1, 0, 0, 0);
				const geometry = { ...source.geometry, joints, weights };
				const part = { ...source, geometry, animated: true, skinned: true };
				const { vertices, shaders } = meshPreparation(part);
				const packed = packVertices(model, geometry, vertices);
				const { attributes, arrayStride } = vertices.buffer;
				const offset = vertices.lanes.length * Float32Array.BYTES_PER_ELEMENT;
				const readIds = (index: number) =>
					Array.from(
						new Uint16Array(packed.buffer, index * arrayStride + offset, ids.length)
					);

				expect(vertices.influences).toBe(layout);
				expect(
					shaders.every((shader) => shader.influenceCount === (normalized.length || 1))
				).toBe(true);
				expect(arrayStride - offset).toBe(ids.length * 2 + normalized.length * 4);
				expect(readIds(0)).toEqual([4, ...ids.slice(1).map(() => 0)]);
				expect(readIds(1)).toEqual(ids);
				expect(readIds(2)).toEqual([1000, ...ids.slice(1).map(() => 0)]);
				const field = attributes.find((a) => a.shaderLocation === MeshAttribute.Weights);
				if (normalized.length) {
					const at = arrayStride + field!.offset;
					expect([...new Float32Array(packed.buffer, at, normalized.length)]).toEqual(
						normalized
					);
				} else {
					expect(field).toBeUndefined();
				}

				expect([...weights.slice(4, 8)]).toEqual(row);
				expect([...joints.slice(4, 8)]).toEqual([5, 7, 300, 511]);
			} finally {
				fetch.mockRestore();
			}
		}
	);

	it('separates shader keys while sharing each buffer layout with rigid nodes', async () => {
		const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(exampleGlb()));

		try {
			const model = await new GltfLoader().load(new URL('https://example.com/actor.glb'));
			const source = createBatch(model).primitives[0];
			const keys = new Set<number>();
			for (const active of [0, 1, 2, 4]) {
				const weights = new Float32Array(12);
				weights.fill(1, 0, active);
				weights[4] = weights[8] = 1;
				const geometry = active
					? { ...source.geometry, weights, joints: new Uint16Array(12) }
					: source.geometry;
				const rigid = meshPreparation({ ...source, geometry, animated: true });
				const part = meshPreparation({
					...source,
					geometry,
					animated: !!active,
					skinned: !!active
				});

				expect(rigid.vertices).toBe(part.vertices);
				expect(rigid.shaders[0].influenceCount).toBe(0);
				keys.add(rigid.shaders[0].key);
				keys.add(part.shaders[0].key);
			}

			expect(keys.size).toBe(8);
		} finally {
			fetch.mockRestore();
		}
	});

	it('decodes an interleaved GLB and prepares all primitives under the model root', async () => {
		const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(exampleGlb()));

		try {
			const model = await new GltfLoader().load(new URL('https://example.com/rover.glb'));
			const geometry = model.meshes[0].primitives[0];
			const bytes = modelBytes(model, geometry.vertices);
			const vertices = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);

			expect(geometry.vertexCount).toBe(3);
			expect(geometry.hasVertexColors).toBe(false);
			expect(Array.from(vertices.subarray(0, VERTEX_FLOATS))).toEqual([
				-1, -1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 1, 1
			]);
			expect(vertices[VERTEX_FLOATS + 6]).toBe(1);
			expect(model.bounds).toEqual({ min: [2, -1, 0], max: [4, 1, 0] });

			const batch = createBatch(model);
			expect(batch.primitives).toHaveLength(2);
			expect(batch.primitives[0].uniforms[12]).toBe(3);
			expect(batch.primitives.map((entry) => entry.blend)).toEqual([false, true]);
			expect(batch.transparentPrimitives).toEqual([{ primitive: 1, x: 3, y: 0, z: 0 }]);
			const lit = meshShader(batch.primitives[0], false, InstanceWinding.Normal);
			const preparation = meshPreparation(batch.primitives[0]);
			expect(preparation.vertices).toBe(vertexLayout(lit.attributes));
			expect(preparation.vertices.buffer.arrayStride).toBe(24);
			expect(preparation.bytes).toBe(72);
			expect(preparation.shaders.map(({ attributes }) => attributes)).toEqual(
				Array(TRANSLATION_VARIANT + 1).fill(lit.attributes)
			);
			expect(preparation.shaders[TRANSLATION_VARIANT].translationOnly).toBe(true);
			expect(meshShader(batch.primitives[0], true, InstanceWinding.Normal).key).not.toBe(
				lit.key
			);
			expect(
				meshShader(batch.primitives[0], false, InstanceWinding.Mixed).varyingWinding
			).toBe(true);
			const mirrored = meshShader(batch.primitives[0], false, InstanceWinding.Mirrored);
			expect(mirrored.varyingWinding).toBe(false);
			expect(mirrored.flipFrontFace).not.toBe(lit.flipFrontFace);
		} finally {
			fetch.mockRestore();
		}
	});

	it('keeps indices on an unlit mesh without normals', async () => {
		const fetch = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(new Response(exampleGlb(true)));

		try {
			const model = await new GltfLoader().load(new URL('https://example.com/rover.glb'));
			const primitive = createBatch(model).primitives[0];
			expect(primitive.geometry.indices?.count).toBe(3);
			expect(meshPreparation(primitive).bytes).toBe(44);
			expect(
				vertexLayout(meshShader(primitive, false, InstanceWinding.Normal).attributes).buffer
					.arrayStride
			).toBe(12);
		} finally {
			fetch.mockRestore();
		}
	});

	it('preserves indexed geometry when the model supplies normals', async () => {
		const encoded = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
		const data = new Uint8Array(encoded.byteLength + 6);
		data.set(new Uint8Array(encoded.buffer));
		new Uint16Array(data.buffer, encoded.byteLength).set([0, 1, 2]);
		const document = {
			asset: { version: '2.0' },
			nodes: [{ mesh: 0 }],
			buffers: [{ uri: 'mesh.bin', byteLength: data.byteLength }],
			bufferViews: [
				{ buffer: 0, byteLength: 36 },
				{ buffer: 0, byteOffset: 36, byteLength: 36 },
				{ buffer: 0, byteOffset: 72, byteLength: 6 }
			],
			accessors: [
				{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
				{ bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
				{ bufferView: 2, componentType: 5123, count: 3, type: 'SCALAR' }
			],
			meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 }] }]
		};
		const fetch = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(Response.json(document))
			.mockResolvedValueOnce(new Response(data));

		try {
			const model = await new GltfLoader().load(
				new URL('https://example.com/models/robot.gltf')
			);
			const indices = model.meshes[0].primitives[0].indices!;
			const bytes = modelBytes(model, indices.data);
			expect(indices.format).toBe(IndexFormat.Uint16);
			expect(
				Array.from(new Uint16Array(bytes.buffer, bytes.byteOffset, indices.count))
			).toEqual([0, 1, 2]);
			expect(fetch.mock.calls[1][0]).toEqual(new URL('https://example.com/models/mesh.bin'));
		} finally {
			fetch.mockRestore();
		}
	});
});
