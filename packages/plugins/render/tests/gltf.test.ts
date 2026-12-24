import { AssetManager } from '@dark-star/assets';
import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld, EntityCommands, query, read, write } from '@dark-star/ecs';
import { Animation, geometry, Graphics, mesh, Mesh, model, unlit } from '@dark-star/graphics';
import { describe, expect, it, vi } from 'vitest';

import { AnimationClips, Render } from '../src';
import { createBatch, InstanceWinding, TRANSLATION_VARIANT } from '../src/graphics/frame';
import { meshPreparation, meshShader, vertexLayout } from '../src/graphics/mesh-layout';
import { GltfLoader } from '../src/loaders/gltf/gltf-loader';
import { registerRenderAssets } from '../src/loaders/render-assets';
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
