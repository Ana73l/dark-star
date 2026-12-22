import { AssetManager } from '@dark-star/assets';
import { createWorld, Entity, EntityCommands, query, write } from '@dark-star/ecs';
import { Aabb3, Geometry3 } from '@dark-star/geometry3';
import { Mesh, RenderComponents, RenderLayers, Tint } from '@dark-star/render-components';
import {
	FrustumPages3,
	PackedGrid3,
	Spatial3,
	SpatialCategory,
	SpatialIndex3,
	SpatialStatic,
	spatialIndex3
} from '@dark-star/spatial';
import { Position3, Scale3, Transforms3 } from '@dark-star/transforms3';
import { describe, expect, it, vi } from 'vitest';

import { instanceVariant, TRANSLATION_VARIANT } from '../src/graphics/frame';
import { frustumPlanes, FRUSTUM_PLANE_FLOATS, identity } from '../src/matrix';
import { MeshSpatialSource } from '../src/mesh-spatial-source';
import { AlphaMode, type ModelAsset } from '../src/model';
import { registerModelLods } from '../src/model-lods';
import { meshes } from '../src/renderer.resource';
import { SceneBatches } from '../src/scene/scene-batches';

const gridOptions = {
	cellSize: 1,
	bounds: { minX: -8, minY: -8, minZ: -8, maxX: 8, maxY: 8, maxZ: 8 }
};

const model = (): ModelAsset => {
	const bounds = { min: [-0.05, -0.05, 0], max: [0.05, 0.05, 0] } as const;

	return {
		buffers: [],
		roots: [0],
		nodes: [{ mesh: 0, children: [], localTransform: identity() }],
		meshes: [
			{
				primitives: [
					{
						vertices: { buffer: 0, byteOffset: 0, byteLength: 0 },
						vertexCount: 3,
						bounds,
						materialSlot: 0,
						morphTargets: []
					}
				]
			}
		],
		materials: [
			{
				baseColor: [1, 1, 1, 1],
				emissive: [0, 0, 0],
				metallic: 0,
				roughness: 1,
				alphaMode: AlphaMode.Opaque,
				alphaCutoff: 0.5,
				doubleSided: false,
				unlit: true,
				normalScale: 1,
				occlusionStrength: 1
			}
		],
		materialSlots: Uint32Array.of(0),
		textures: [],
		skins: [],
		clips: [],
		bounds
	};
};

describe('persistent scene batches', () => {
	it('queues each changed batch once and retains it until uploads are consumed', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const ids = assets.register({ moving: 'moving.mesh', still: 'still.mesh' });
		await assets.preload(ids);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(RenderComponents)
			.build();
		world.revisions.enable();
		const scene = new SceneBatches(store, world.registry);
		const rows = meshes.resolve(world);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(4, [Mesh, Position3, Tint], (mesh) => {
				mesh.asset = ids.moving;
			});
			commands.spawn([Mesh, Position3], (mesh) => {
				mesh.asset = ids.still;
			});
		});
		scene.update(rows, planes, 1, true);
		expect(scene.dirty).toHaveLength(2);
		const moving = scene.active.find((batch) => batch.model === store.get(ids.moving));
		scene.finishUploads();

		const positions = query().with(Position3, Tint).select(write(Position3));
		await world.execute([positions], (rows) =>
			rows.each((position) => {
				position.x = 0.25;
			})
		);
		scene.update(rows, planes, 1, false);
		expect(scene.dirty).toEqual([moving]);
		scene.update(rows, planes, 1, false);
		expect(scene.dirty).toEqual([moving]);
		scene.finishUploads();
		scene.update(rows, planes, 1, true);
		expect(scene.dirty).toHaveLength(0);
	});

	it('retains clean buffers and updates a moved slot after removing an instance on another page', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const ids = assets.register({ shape: 'shape.mesh' });
		await assets.load(ids.shape);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(RenderComponents)
			.build();
		world.revisions.enable();
		const scene = new SceneBatches(store, world.registry);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		const rows = meshes.resolve(world);

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Mesh, Position3], (mesh) => {
				mesh.asset = ids.shape;
			});
		});
		scene.update(rows, planes, 1, true);
		const batch = scene.active[0];
		expect(batch.attributes.data.length).toBe(0);
		expect(instanceVariant(batch)).toBe(TRANSLATION_VARIANT);

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Mesh, Position3, Tint, Scale3], (mesh, position, tint, scale) => {
				mesh.asset = ids.shape;
				position.x = 0.25;
				tint.r = 0.5;
				scale.x = -1;
				scale.y = scale.z = 1;
			});
		});

		expect(scene.update(rows, planes, 1, true)).toBe(true);
		expect(scene.active).toEqual([batch]);
		expect(batch.count).toBe(2);
		expect(batch.attributes.data.subarray(0, 11)).toEqual(
			Float32Array.of(0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1)
		);
		expect(batch.tintedCount).toBe(1);
		expect(batch.mirroredCount).toBe(1);

		for (const stream of [batch.positions, batch.attributes]) {
			stream.start = Infinity;
			stream.end = 0;
		}

		expect(scene.update(rows, planes, 1, false)).toBe(false);
		expect(batch.positions.end).toBe(0);
		expect(batch.attributes.end).toBe(0);

		const uncolored = query().with(Mesh).without(Tint).select(Entity);
		await world.execute([uncolored, EntityCommands], (models, commands) => {
			models.each((entity) => commands.destroy(entity.id));
		});
		scene.update(rows, planes, 1, false);
		expect(scene.active).toEqual([batch]);
		expect(batch.count).toBe(1);
		expect(batch.tintedCount).toBe(1);
		expect(batch.mirroredCount).toBe(1);
		const revision = scene.batchRevision;
		expect(batch.positions.data[0]).toBe(0.25);
		expect(batch.attributes.data[7]).toBe(0.5);
		batch.attributes.start = Infinity;
		batch.attributes.end = 0;

		await world.execute(
			[query().with(Tint, Position3).select(write(Position3))],
			(positions) => {
				positions.each((position) => {
					position.x = 0.5;
				});
			}
		);
		scene.update(rows, planes, 1, false);
		expect(batch.positions.data[0]).toBe(0.5);
		expect(batch.attributes.end).toBe(0);
		expect(scene.batchRevision).toBe(revision);

		await world.execute([query().with(Scale3).select(write(Scale3))], (scales) => {
			scales.each((scale) => {
				scale.x = 1;
			});
		});
		scene.update(rows, planes, 1, false);
		expect(batch.mirroredCount).toBe(0);
		expect(scene.batchRevision).toBeGreaterThan(revision);
		await world.execute(
			[query().with(Tint).select(Entity), EntityCommands],
			(colored, commands) => {
				colored.each((entity) => {
					commands.detach(entity.id, Tint);
					commands.detach(entity.id, Scale3);
				});
			}
		);
		scene.update(rows, planes, 1, false);
		expect(batch.count).toBe(1);
		expect(batch.tintedCount).toBe(0);
		expect(batch.mirroredCount).toBe(0);
		expect(scene.batchRevision).toBeGreaterThan(revision);
		expect(instanceVariant(batch)).toBe(TRANSLATION_VARIANT);
	});

	it('refreshes visibility after layer and camera changes, mesh swaps, and asset reloads', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const ids = assets.register({
			first: 'first.mesh',
			second: 'second.mesh',
			spare: 'spare.mesh'
		});
		await assets.load(ids.first);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(RenderComponents)
			.build();
		world.revisions.enable();
		const scene = new SceneBatches(store, world.registry);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		const rows = meshes.resolve(world);

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Position3, Mesh, RenderLayers], (_position, mesh, layers) => {
				mesh.asset = ids.first;
				layers.mask = 1;
			});
		});
		scene.update(rows, planes, 1, true);
		expect(scene.active).toHaveLength(1);
		await assets.load(ids.spare);
		expect(scene.update(rows, planes, 1, false)).toBe(false);
		scene.update(rows, planes, 2, false);
		expect(scene.active).toHaveLength(0);
		scene.update(rows, planes, 1, false);
		expect(scene.active).toHaveLength(1);

		const shifted = identity();
		shifted[12] = 3;
		frustumPlanes(planes, shifted);
		scene.update(rows, planes, 1, true);
		expect(scene.active).toHaveLength(0);
		frustumPlanes(planes, identity());
		scene.update(rows, planes, 1, true);
		expect(scene.active).toHaveLength(1);

		await world.execute([query().with(Mesh).select(write(Mesh))], (meshes) => {
			meshes.each((mesh) => {
				mesh.asset = ids.second;
			});
		});
		scene.update(rows, planes, 1, false);
		expect(scene.active).toHaveLength(0);
		await assets.load(ids.second);
		scene.update(rows, planes, 1, false);
		expect(scene.active[0]?.model).toBe(store.get(ids.second));
		const old = scene.active[0].model;
		assets.unload(ids.second);
		scene.release(old);
		scene.update(rows, planes, 1, false);
		expect(scene.active).toHaveLength(0);
		await assets.load(ids.second);
		scene.update(rows, planes, 1, false);
		expect(scene.active[0]?.model).toBe(store.get(ids.second));
		expect(scene.active[0]?.model).not.toBe(old);
	});

	it('culls separated rows on the same page and updates them after movement', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(RenderComponents)
			.build();
		world.revisions.enable();
		const scene = new SceneBatches(store, world.registry);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		const rows = meshes.resolve(world);
		const origin = identity();
		frustumPlanes(planes, origin);

		await world.execute([EntityCommands], (commands) => {
			commands.spawn(256, [Mesh, Position3], (mesh, position, row) => {
				mesh.asset = shape;
				position.x = row % 2 === 0 ? 0 : 6;
			});
		});
		scene.update(rows, planes, 1, true);
		expect(scene.active[0].count).toBe(128);
		expect(scene.active[0].positions.data[0]).toBe(0);

		const shifted = identity();
		shifted[12] = -6;
		frustumPlanes(planes, shifted);
		scene.update(rows, planes, 1, true);
		expect(scene.active[0].count).toBe(128);
		expect(scene.active[0].positions.data[0]).toBe(6);

		await world.execute(
			[query().with(Mesh, Position3).select(write(Position3))],
			(positions) => {
				positions.each((position) => {
					position.x = 6;
				});
			}
		);
		scene.update(rows, planes, 1, false);
		expect(scene.active[0].count).toBe(256);

		await world.execute(
			[query().with(Mesh, Position3).select(write(Position3))],
			(positions) => {
				positions.each((position) => {
					position.x = 9;
				});
			}
		);
		scene.update(rows, planes, 1, false);
		expect(scene.active).toHaveLength(0);
	});

	it('shares one mesh index across views, preserving scaled edges, layers and page moves', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		const spatial = spatialIndex3(PackedGrid3, gridOptions, MeshSpatialSource);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(RenderComponents)
			.addPlugin(Spatial3([spatial]))
			.build();
		const index = world.resources.get(spatial);
		const frustum = vi.spyOn(index, 'queryFrustumPages');
		using hits = new FrustumPages3(index);
		const left = new SceneBatches(store, world.registry, undefined, undefined, hits);
		const right = new SceneBatches(store, world.registry, undefined, undefined, hits);
		const rows = meshes.resolve(world);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		const other = new Float32Array(FRUSTUM_PLANE_FLOATS);
		const shifted = identity();
		shifted[12] = -6;
		frustumPlanes(planes, identity());
		frustumPlanes(other, shifted);

		await world.execute([EntityCommands], (commands) => {
			commands.spawn(4, [Mesh, Position3, Scale3, RenderLayers], (mesh, p, scale, layers, row) => {
				mesh.asset = shape;
				p.x = row < 2 ? 1.125 : 6;
				scale.x = row === 0 ? -2 : 1;
				scale.y = scale.z = 1;
				layers.mask = row === 3 ? 2 : 1;
			});
			commands.spawn([SpatialStatic, Mesh, Position3], (mesh) => {
				mesh.asset = shape;
			});
		});
		await world.tick();
		expect(index.count).toBe(5);
		left.update(rows, planes, 1, true);
		right.update(rows, other, 1, true);
		expect(left.active[0].count).toBe(2);
		expect(left.active[0].mirroredCount).toBe(1);
		expect(right.active[0].count).toBe(1);
		expect(frustum).toHaveBeenCalledTimes(2);
		left.update(rows, planes, 1, false);
		expect(frustum).toHaveBeenCalledTimes(2);

		const moving = query().with(Mesh, Scale3, Position3).select(Entity, write(Position3));
		await world.execute([moving, EntityCommands], (batches, commands) => {
			for (const [, ids, position] of batches) {
				position.x[0] = 6;
				position.x[1] = 0;
				commands.attach(ids[1], SpatialStatic);
				commands.destroy(ids[2]);
			}
		});
		await world.tick();
		left.update(rows, planes, 1, false);
		right.update(rows, other, 1, false);
		expect(index.count).toBe(4);
		expect(left.active[0].count).toBe(2);
		expect(left.active[0].mirroredCount).toBe(0);
		expect(right.active[0].count).toBe(1);
		expect(right.active[0].mirroredCount).toBe(1);
		right.update(rows, other, 3, false);
		expect(right.active[0].count).toBe(2);
	});

	it('keeps a growing mesh visible when a previous page already triggered the frustum query', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		const spatial = spatialIndex3(PackedGrid3, gridOptions, MeshSpatialSource);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(RenderComponents)
			.addPlugin(Spatial3([spatial]))
			.build();
		const index = world.resources.get(spatial);
		const queryPages = vi.spyOn(index, 'queryFrustumPages');
		using hits = new FrustumPages3(index);
		const scene = new SceneBatches(store, world.registry, undefined, undefined, hits);
		const rows = meshes.resolve(world);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(2, [Mesh, Position3], (mesh, p, row) => {
				mesh.asset = shape;
				p.x = row * 6;
			});
			commands.spawn([Mesh, Position3, Scale3], (mesh, p, scale) => {
				mesh.asset = shape;
				p.x = 1.25;
				scale.x = scale.y = scale.z = 1;
			});
		});
		await world.tick();
		scene.update(rows, planes, 1, true);
		expect(scene.active[0].count).toBe(1);

		const scales = query().with(Scale3).select(write(Scale3));
		await world.execute([scales], (batches) => {
			for (const [, scale] of batches) {
				scale.x[0] = 4;
			}
		});
		await world.tick();
		scene.update(rows, planes, 1, true);
		expect(scene.active[0].count).toBe(2);
		expect(queryPages).toHaveBeenCalledTimes(2);
		scene.update(rows, planes, 1, true);
		expect(scene.active[0].count).toBe(2);
		expect(queryPages).toHaveBeenCalledTimes(3);
	});

	it('keeps unindexed meshes and empty category masks visible beside gameplay bounds', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(RenderComponents)
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(PackedGrid3, gridOptions))
			.build();
		const index = world.resources.get(SpatialIndex3);
		using hits = new FrustumPages3(index);
		const scene = new SceneBatches(store, world.registry, undefined, undefined, hits);
		const rows = meshes.resolve(world);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(64, [Mesh, Position3, Aabb3], (mesh, p, box, row) => {
				mesh.asset = shape;
				p.x = row % 2 === 0 ? 0 : 6;
				box.minX = p.x - 10;
				box.maxX = p.x + 10;
			});
			commands.spawn(2, [Mesh, Position3], (mesh, p, row) => {
				mesh.asset = shape;
				p.x = row * 6;
			});
			commands.spawn(2, [Mesh, Position3, Aabb3, SpatialCategory], (mesh, p, box, mask, row) => {
				mesh.asset = shape;
				p.x = box.minX = box.maxX = row * 6;
				mask.mask = row;
			});
			commands.spawn([Aabb3]);
		});
		await world.tick();
		scene.update(rows, planes, 1, true);
		expect(scene.active[0].count).toBe(34);
		const shifted = identity();
		shifted[12] = -6;
		frustumPlanes(planes, shifted);
		scene.update(rows, planes, 1, true);
		expect(scene.active[0].count).toBe(34);
		expect(scene.active[0].positions.data[0]).toBe(6);

		const categories = query().with(SpatialCategory).select(write(SpatialCategory));
		for (const mask of [1, 0]) {
			await world.execute([categories], (batches) => {
				for (const [count, category] of batches) {
					for (let row = 0; row < count; row++) {
						category.mask[row] = mask;
					}
				}
			});
			await world.tick();
			scene.update(rows, planes, 1, true);
			expect(scene.active[0].count).toBe(34);
		}
	});

	it('uses projected size for either camera and keeps the selected LOD near the threshold', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const ids = assets.register({ base: 'base.mesh', low: 'low.mesh' });
		const lods = registerModelLods(assets, [
			{ model: 'base.mesh', levels: [{ model: 'low.mesh', maxProjectedDiameter: 10 }] }
		]);
		await assets.preload(ids);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(RenderComponents)
			.build();
		world.revisions.enable();
		const scene = new SceneBatches(store, world.registry, lods);
		const rows = meshes.resolve(world);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		const projection = { view: identity(), pixelsPerUnit: 160, perspective: false };
		frustumPlanes(planes, identity());
		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Mesh, Position3, Scale3], (mesh, _position, scale) => {
				mesh.asset = ids.base;
				scale.x = scale.y = scale.z = 1;
			});
		});

		for (const [pixels, wanted] of [
			[160, ids.base],
			[135, ids.base],
			[120, ids.low],
			[145, ids.low],
			[170, ids.base]
		]) {
			projection.pixelsPerUnit = pixels;
			scene.update(rows, planes, 1, true, undefined, false, projection);
			expect(scene.active[0]?.model).toBe(store.get(wanted));
		}

		projection.perspective = true;
		projection.view[14] = -3;
		projection.pixelsPerUnit = 250;
		scene.update(rows, planes, 1, true, undefined, false, projection);
		expect(scene.active[0]?.model).toBe(store.get(ids.low));
		await world.execute([query().with(Scale3).select(write(Scale3))], (scales) => {
			scales.each((scale) => {
				scale.x = 2;
			});
		});
		scene.update(rows, planes, 1, false, undefined, false, projection);
		expect(scene.active[0]?.model).toBe(store.get(ids.base));
	});

	it('switches LODs for a moving camera and falls back when a preferred model is unavailable', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const lods = registerModelLods(assets, [
			{
				model: 'base.mesh',
				levels: [
					{ model: 'low.mesh', distance: 5 },
					{ model: 'lowest.mesh', distance: 10 }
				]
			},
			{
				model: 'low.mesh',
				levels: [{ model: 'lowest.mesh', distance: 10 }]
			},
			{
				model: 'parent.mesh',
				levels: [{ model: 'low.mesh', distance: 5 }]
			}
		]);
		const ids = assets.register({
			base: 'base.mesh',
			low: 'low.mesh',
			lowest: 'lowest.mesh',
			parent: 'parent.mesh'
		});
		await assets.load(ids.base);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(RenderComponents)
			.build();
		world.revisions.enable();
		let uploading: ModelAsset | undefined;
		const scene = new SceneBatches(store, world.registry, lods, (model) => model !== uploading);
		const rows = meshes.resolve(world);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		const eye = new Float32Array([0, 0, 12]);

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Mesh, Position3], (mesh) => {
				mesh.asset = ids.base;
			});
		});
		scene.update(rows, planes, 1, true, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.base));
		await assets.load(ids.low);
		scene.update(rows, planes, 1, false, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.low));
		await assets.load(ids.lowest);
		uploading = store.get(ids.lowest);
		scene.update(rows, planes, 1, false, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.low));
		uploading = undefined;
		scene.update(rows, planes, 1, false, eye, true);
		expect(scene.active[0]?.model).toBe(store.get(ids.lowest));
		expect(scene.active).toHaveLength(1);
		const batch = scene.active[0];

		for (const stream of [batch.positions, batch.attributes]) {
			stream.start = Infinity;
			stream.end = 0;
		}

		const { unrelated } = assets.register({ unrelated: 'unrelated.mesh' });
		await assets.load(unrelated);
		scene.update(rows, planes, 1, false, eye);
		expect(scene.active).toEqual([batch]);
		expect(batch.positions.end).toBe(0);
		expect(batch.attributes.end).toBe(0);

		eye[2] = 8;
		scene.update(rows, planes, 1, true, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.low));
		eye[2] = 0;
		scene.update(rows, planes, 1, true, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.base));

		const meshIds = query().with(Mesh).select(write(Mesh));
		eye[2] = 12;
		await world.execute([meshIds], (meshes) =>
			meshes.each((mesh) => {
				mesh.asset = ids.low;
			})
		);
		scene.update(rows, planes, 1, true, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.lowest));
		await world.execute([meshIds], (meshes) =>
			meshes.each((mesh) => {
				mesh.asset = ids.parent;
			})
		);
		scene.update(rows, planes, 1, false, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.low));
		const unloaded = store.get(ids.lowest)!;
		assets.unload(ids.lowest);
		scene.release(unloaded);
		scene.update(rows, planes, 1, false, eye);
		await world.execute([meshIds], (meshes) =>
			meshes.each((mesh) => {
				mesh.asset = ids.low;
			})
		);
		scene.update(rows, planes, 1, false, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.low));
	});
});
