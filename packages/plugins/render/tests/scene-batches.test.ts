import { AssetManager } from '@dark-star/assets';
import { createWorld, Entity, EntityCommands, NIL_ID, query, write } from '@dark-star/ecs';
import { Aabb3, Geometry3 } from '@dark-star/geometry3';
import {
	ActiveCamera, Animation, Graphics, Hidden, Mesh, OrthographicCamera3, PerspectiveCamera3, RenderLayers,
	ShadowCaster3, ShadowReceiver3, Tint
} from '@dark-star/graphics';
import {
	FrustumQueryBatch3,
	PackedGrid3,
	Spatial3,
	SpatialCategory,
	SpatialIndex3,
	SpatialStatic,
	spatialIndex3
} from '@dark-star/spatial';
import { Position3, Rotation3, Scale3, Transforms3 } from '@dark-star/transforms3';
import { describe, expect, it, vi } from 'vitest';

import { ClipLibrary } from '../src/animation/animation-clips.resource';
import { bakeBones, modelAnimations } from '../src/animation/baked-bones';
import { ModelRig } from '../src/animation/model-rig';
import { instanceVariant, TRANSLATION_VARIANT, ViewUniformOffset } from '../src/graphics/frame';
import { InstanceArena } from '../src/graphics/instance-arena';
import { meshPreparation } from '../src/graphics/mesh-layout';
import {
	compose, containsFrustum, frustumPlanes, FRUSTUM_PLANE_FLOATS, identity, multiply, perspective
} from '../src/matrix';
import { MeshSpatialSource } from '../src/mesh-spatial-source';
import { AlphaMode, AnimationChannel, Interpolation, type ModelAsset } from '../src/model';
import { registerModelLods } from '../src/model-lods';
import { cameras, meshes } from '../src/renderer.resource';
import { CameraView } from '../src/scene/camera-view';
import { InstanceExtraction } from '../src/scene/instance-extraction';
import { Range } from '../src/scene/instance-partition';
import { LocalExtraction, preferLocalPacking } from '../src/scene/local-extraction';
import { MeshPages } from '../src/scene/mesh-pages';
import { pageLod } from '../src/scene/page-visibility';
import { SceneBatches } from '../src/scene/scene-batches';
import { ShadowQuality } from '../src/shadow-settings3.singleton';
import { DirectionalShadows } from '../src/shadows/directional-shadows';

const gridOptions = {
	cellSize: 1,
	bounds: { minX: -8, minY: -8, minZ: -8, maxX: 8, maxY: 8, maxZ: 8 }
};

const model = (alphaMode: AlphaMode = AlphaMode.Opaque): ModelAsset => {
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
				alphaMode,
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

describe('directional shadow extraction', () => {
	it('extends a stationary caster batch once and invalidates it on edits and camera jumps', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = await assets.preload({ shape: 'shape.mesh' });
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.registerComponent(SpatialStatic)
			.build();
		world.revisions.enable();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([ActiveCamera, Position3, Rotation3, OrthographicCamera3], (p, q, lens) => {
				p.z = 4;
				q.w = 1;
				lens.height = 2;
				lens.near = 0.1;
				lens.far = 10;
			});
			commands.spawn(2, [Mesh, Position3, SpatialStatic, ShadowCaster3, ShadowReceiver3], (mesh, p, row) => {
				mesh.asset = shape;
				p.x = 2 * row;
			});
		});
		await world.tick();

		const pages = new MeshPages(store, world.registry);
		const view = new CameraView(NIL_ID, new SceneBatches(pages), false);
		view.width = view.height = 128;
		const shadows = new DirectionalShadows();
		const sun = { size: 512, depthBias: 0, normalBias: 0 };
		const light = Float32Array.of(0, 0, 1);
		const positions = query().with(ActiveCamera, Position3).select(write(Position3));
		const update = async (x: number) => {
			await world.execute([positions], (rows) => {
				for (const [, p] of rows) {
					p.x[0] = x;
				}
			});
			await world.tick();
			pages.update(meshes.resolve(world), false, undefined, undefined, true);
			const [camera] = cameras.resolve(world);
			view.updateCamera(camera, 0);
			shadows.prepare(view, light, sun, ShadowQuality.Low, []);
			shadows.collect(pages, view);

			return shadows.cascades[0];
		};

		const cascade = await update(0);
		const initial = cascade.matrix.slice();
		expect(cascade.fixed.batches[0].count).toBe(1);
		expect((await update(0.1)).dirty).toBe(false);
		await update(1.2);
		expect(cascade.matrix).toEqual(initial);
		expect(cascade.retainDepth).toBe(true);
		expect(cascade.extendFixed).toBe(true);
		expect(cascade.fixed.starts[0]).toBe(1);
		expect(cascade.fixed.batches[0].count).toBe(2);
		expect((await update(0)).dirty).toBe(false);
		expect((await update(1.2)).dirty).toBe(false);

		const casters = query().with(SpatialStatic, Position3).select(write(Position3));
		await world.execute([casters], (rows) => {
			for (const [, p] of rows) {
				p.x[1] = 20;
			}
		});
		await update(0);
		expect(cascade.dirty).toBe(true);
		expect(cascade.retainDepth).toBe(false);
		expect(cascade.fixed.batches[0].count).toBe(1);
		expect(cascade.fixed.starts[0]).toBe(0);

		await update(20);
		expect(cascade.matrix).not.toEqual(initial);
		expect(cascade.retainDepth).toBe(false);
		expect(cascade.fixed.batches[0].positions.data[0]).toBe(20);
		light[0] = 1;
		expect((await update(20)).retainDepth).toBe(false);
	});

	it('selects depth variants from surviving casters and resets reused batches between views', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model(AlphaMode.Mask) } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.registerComponent(SpatialStatic)
			.build();

		const layers = [1, 2, 3, 4, 1];
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(
				layers.length,
				[ActiveCamera, Position3, Rotation3, OrthographicCamera3, RenderLayers],
				(p, q, lens, layer, row) => {
					p.z = 4;
					q.w = 1;
					lens.height = 2;
					lens.near = 0.1;
					lens.far = 8;
					layer.mask = layers[row];
				}
			);
			commands.spawn([Mesh, Position3, ShadowReceiver3, ShadowCaster3, RenderLayers], (mesh, _, layer) => {
				mesh.asset = shape;
				layer.mask = 1;
			});
			commands.spawn(
				2,
				[Mesh, Position3, ShadowCaster3, Scale3, Tint, RenderLayers],
				(mesh, _, scale, tint, layer, row) => {
					mesh.asset = shape;
					scale.x = -1;
					scale.y = row ? -1 : 1;
					scale.z = 1;
					tint.a = row ? 1 : 0;
					layer.mask = row ? 4 : 2;
				}
			);
		});
		await world.tick();

		const pages = new MeshPages(store, world.registry);
		pages.update(meshes.resolve(world), false, undefined, undefined, true);
		const view = new CameraView(NIL_ID, new SceneBatches(pages), false);
		view.width = view.height = 64;
		const [camera] = cameras.resolve(world);
		const shadows = new DirectionalShadows();
		const light = Float32Array.of(0, 0, 1);
		const sun = { size: 256, depthBias: 0, normalBias: 0 };
		const shader = (row: number) => {
			view.updateCamera(camera, row);
			shadows.prepare(view, light, sun, ShadowQuality.Low, []);
			shadows.collect(pages, view);
			const [batch] = shadows.cascades[0].moving.batches;
			return meshPreparation(batch.primitives[0]).shaders[instanceVariant(batch)];
		};

		expect(shader(0).translationOnly).toBe(true);
		expect(shader(1)).toMatchObject({ flipFrontFace: true, varyingWinding: false, tinted: true });
		expect(shader(2)).toMatchObject({ varyingWinding: true, tinted: true });
		expect(shader(3)).toMatchObject({ flipFrontFace: false, varyingWinding: false, tinted: false });
		expect(shader(4).translationOnly).toBe(true);
	});

	it('keeps shadow detail per cascade across a camera LOD boundary and updates after resizing', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const ids = assets.register({ shape: 'shape.mesh', low: 'low.mesh' });
		const lods = registerModelLods(assets, [
			{ model: 'shape.mesh', levels: [{ model: 'low.mesh', distance: 4.5 }] }
		]);
		await assets.preload(ids);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.registerComponent(SpatialStatic)
			.build();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([ActiveCamera, Position3, Rotation3, PerspectiveCamera3], (p, q, lens) => {
				p.z = 3;
				q.w = 1;
				lens.fovY = Math.PI / 2;
				lens.near = 0.1;
				lens.far = 20;
			});
			commands.spawn([Mesh, Position3, SpatialStatic, ShadowCaster3, ShadowReceiver3], (mesh) => {
				mesh.asset = ids.shape;
			});
		});
		await world.tick();

		const pages = new MeshPages(store, world.registry, lods);
		pages.update(meshes.resolve(world), false, undefined, undefined, true);
		const view = new CameraView(NIL_ID, new SceneBatches(pages), false);
		const shadows = new DirectionalShadows();
		const sun = { size: 1024, depthBias: 0, normalBias: 0 };
		const light = Float32Array.of(0, 0, 1);
		const update = (size: number) => {
			view.width = view.height = size;
			const [camera] = cameras.resolve(world);
			view.updateCamera(camera, 0);
			shadows.prepare(view, light, sun, ShadowQuality.Medium, []);
			shadows.collect(pages, view);

			return shadows.cascades.map((cascade) => cascade.fixed.batches[0].model);
		};

		const shape = store.get(ids.shape);
		const low = store.get(ids.low);
		const initial = update(512);
		expect(initial[0]).toBe(shape);
		expect(initial[1]).toBe(low);
		const cameraPosition = query().with(ActiveCamera, Position3).select(write(Position3));
		await world.execute([cameraPosition], (rows) => {
			for (const [, p] of rows) {
				p.z[0] = 4.8;
			}
		});
		await world.tick();
		const moved = update(512);
		expect(moved[0]).toBe(shape);
		expect(moved[1]).toBe(low);
		expect(update(1024)[0]).toBe(low);
	});

	it('culls from the light, respects layers, and reuses depth until a caster moves', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		const spatial = spatialIndex3(PackedGrid3, gridOptions, MeshSpatialSource);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.addPlugin(Spatial3([spatial]))
			.build();
		world.revisions.enable();
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(
				[ActiveCamera, Position3, Rotation3, OrthographicCamera3, RenderLayers],
				(p, q, lens, layers) => {
					p.z = 4;
					q.w = 1;
					lens.height = 2;
					lens.near = 0.1;
					lens.far = 8;
					layers.mask = 1;
				}
			);
			commands.spawn([Position3, Mesh, ShadowReceiver3], (_, mesh) => {
				mesh.asset = shape;
			});
			commands.spawn(2, [Position3, Mesh, ShadowCaster3, RenderLayers], (p, mesh, layers, row) => {
				p.x = p.z = 2;
				mesh.asset = shape;
				layers.mask = row + 1;
			});
		});
		await world.tick();

		const pages = new MeshPages(store, world.registry);
		const view = new CameraView(NIL_ID, new SceneBatches(pages), false);
		view.width = view.height = 64;
		const [camera] = cameras.resolve(world);
		view.updateCamera(camera, 0);
		const shadows = new DirectionalShadows();
		const light = Float32Array.of(Math.SQRT1_2, 0, Math.SQRT1_2);
		const sun = { size: 256, depthBias: 0, normalBias: 0 };
		const visibility = new FrustumQueryBatch3();
		const update = () => {
			const queries = [view];
			shadows.prepare(view, light, sun, ShadowQuality.Low, queries);
			visibility.prepare(world.resources.get(spatial), queries);
			visibility.finish();
			pages.update(meshes.resolve(world), false, undefined, visibility.result(0), true);
			shadows.collect(pages, view, visibility);
			return shadows.cascades[0];
		};

		const cascade = update();
		expect(shadows.size).toBe(256);
		expect(cascade.index).toBe(1);
		expect(cascade.moving.batches[0].count).toBe(1);
		expect(cascade.dirty).toBe(true);
		expect(update().dirty).toBe(false);

		const receivers = query().with(ShadowReceiver3, Position3).select(write(Position3));
		await world.execute([receivers], (rows) => {
			for (const [, p] of rows) {
				p.x[0] = 0.2;
			}
		});
		await world.tick();
		expect(update().dirty).toBe(false);

		const casters = query().with(ShadowCaster3, Position3).select(write(Position3));
		await world.execute([casters], (rows) => {
			for (const [, p] of rows) {
				p.y[0] = 7;
			}
		});
		await world.tick();
		expect(update().dirty).toBe(true);
		expect(cascade.moving.batches).toHaveLength(0);
		expect(update().dirty).toBe(false);
	});

	it('packs the receiver flag per instance even when the asset is shared across worker ranges', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		await using world = await createWorld().addPlugin(Transforms3).addPlugin(Graphics).build();
		world.revisions.enable();
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(50_000, [Mesh, Position3], (mesh, p) => {
				mesh.asset = shape;
				p.x = -0.5;
			});
			commands.spawn(50_000, [Mesh, Position3, ShadowReceiver3], (mesh, p) => {
				mesh.asset = shape;
				p.x = 0.5;
			});
		});

		const pages = new MeshPages(store, world.registry);
		const view = new CameraView(NIL_ID, new SceneBatches(pages), false);
		frustumPlanes(view.planes, identity());
		vi.spyOn(view, 'changed', 'get').mockReturnValue(true);
		const update = extractionFrames(new InstanceExtraction(), pages, meshes.resolve(world), [view], true);
		// The first incremental frame establishes the visible count for the worker cutoff.
		expect(update()).toBe(0);
		expect(update()).toBeGreaterThan(1);
		const batch = view.batches[0];
		expect(batch.count).toBe(100_000);
		expect(batch.layout.receiver).toBe(0);
		let mismatches = 0;
		for (let i = 0; i < batch.count; i++) {
			mismatches += Number(batch.attributes.data[i] !== Number(batch.positions.data[3 * i] > 0));
		}
		expect(mismatches).toBe(0);
	});
});

describe('persistent scene batches', () => {
	it('hides a static mesh from all cameras and restores its original layers', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = await assets.preload({ shape: 'shape.mesh' });
		const spatial = spatialIndex3(PackedGrid3, gridOptions, MeshSpatialSource);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.addPlugin(Spatial3([spatial]))
			.build();
		world.revisions.enable();
		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Mesh, Position3, RenderLayers, SpatialStatic], (mesh, _, layers) => {
				mesh.asset = shape;
				layers.mask = 2;
			});
		});

		const [[, ids]] = query().with(Mesh).select(Entity).resolve(world);
		const id = ids[0];
		const pages = new MeshPages(store, world.registry);
		const scene = new SceneBatches(pages);
		const rows = meshes.resolve(world);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		const count = (mask: number) => {
			pages.update(rows, false);
			scene.update(planes, mask, false);
			return scene.active[0]?.count ?? 0;
		};

		await world.tick();
		expect(count(2)).toBe(1);
		await world.execute([EntityCommands], (commands) => commands.attach(id, Hidden));
		await world.tick();
		expect(count(2)).toBe(0);
		expect(count(0xffff_ffff)).toBe(0);
		expect(world.resources.get(spatial).count).toBe(1);

		await world.execute([EntityCommands], (commands) => commands.detach(id, Hidden));
		await world.tick();
		expect(count(1)).toBe(0);
		expect(count(2)).toBe(1);
	});

	it('reuses spatial candidates across small camera moves while drawing the exact view', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		const spatial = spatialIndex3(PackedGrid3, gridOptions, MeshSpatialSource);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.addPlugin(Spatial3([spatial]))
			.build();
		world.revisions.enable();
		await world.execute([EntityCommands], (commands) => {
			commands.spawn([ActiveCamera, Position3, Rotation3, OrthographicCamera3], (p, q, lens) => {
				p.z = 4;
				q.w = 1;
				lens.height = 2;
				lens.near = 0.1;
				lens.far = 8;
			});
			commands.spawn(3, [Mesh, Position3, SpatialStatic], (mesh, p, row) => {
				mesh.asset = shape;
				p.x = [0, 1.08, 1.4][row];
			});
		});
		await world.tick();

		const pages = new MeshPages(store, world.registry);
		const view = new CameraView(NIL_ID, new SceneBatches(pages), false);
		view.width = view.height = 64;
		const visibility = new FrustumQueryBatch3();
		const index = world.resources.get(spatial);
		const rows = meshes.resolve(world);
		const [camera] = cameras.resolve(world);
		const update = () => {
			view.updateCamera(camera, 0);
			visibility.prepare(index, [view.spatialQuery()]);
			visibility.finish();
			const hits = visibility.result(0);
			pages.update(rows, false, undefined, hits);
			view.scene.update(view.planes, view.layers, view.changed, undefined, undefined, hits);
			return view.batches[0]?.count ?? 0;
		};
		const move = query()
			.with(ActiveCamera, Position3, Rotation3, OrthographicCamera3)
			.select(write(Position3), write(Rotation3), write(OrthographicCamera3));
		const look = async (x: number, height: number, yaw = 0) => {
			await world.execute([move], (batches) => {
				for (const [, p, q, lens] of batches) {
					p.x[0] = x;
					q.y[0] = Math.sin(yaw / 2);
					q.w[0] = Math.cos(yaw / 2);
					lens.height[0] = height;
				}
			});
			return update();
		};

		// Once the mesh radius is known, the second mesh is inside the
		// spatial margin but outside the camera until it moves right.
		expect(update()).toBe(1);
		expect(update()).toBe(1);
		const reset = vi.spyOn(visibility.result(0), 'reset');
		// At x = 0.02 only the enclosing sphere reaches the camera.
		expect(await look(0.02, 2)).toBe(1);
		expect(await look(0.035, 2)).toBe(2);
		expect(await look(0, 2, 0.001)).toBe(1);
		expect(reset).not.toHaveBeenCalled();
		expect(pages.fixed.changed).toBe(false);
		expect(pages.dirtyCount).toBe(0);

		expect(await look(0, 3)).toBe(3);
		expect(await look(0, 2)).toBe(1);
		expect(await look(3, 2)).toBe(0);
		expect(await look(0, 2, Math.PI)).toBe(0);
		expect(reset).toHaveBeenCalledTimes(4);
	});

	it('shares a compatible slab for small groups and repacks unchanged meshes when the format changes', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const ids = assets.register({ shape: 'shape.mesh', other: 'other.mesh' });
		await assets.preload(ids);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.build();
		world.revisions.enable();
		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Mesh, Position3, Tint], (mesh, _, tint) => {
				mesh.asset = ids.shape;
				tint.b = 0.5;
			});
		});
		const pages = new MeshPages(store, world.registry);
		const scene = new SceneBatches(pages);
		const rows = meshes.resolve(world);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		pages.update(rows, false);
		scene.update(planes, 1, true);
		const batch = scene.active[0];
		expect(batch.layout.stride).toBe(3);
		scene.finishUploads();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn(2048, [Mesh, Position3, Rotation3, Tint], (mesh, _, rotation) => {
				mesh.asset = ids.other;
				rotation.w = 1;
			});
		});
		pages.update(rows, false);
		scene.update(planes, 1, false);
		expect(batch.layout).toBe(scene.active.find((entry) => entry !== batch)?.layout);
		expect(batch.attributes.data.subarray(0, 7)).toEqual(Float32Array.of(0, 0, 0, 1, 0, 0, 0.5));
		scene.finishUploads();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn(2048, [Mesh, Position3, Tint, RenderLayers], (mesh, _, tint, layers) => {
				mesh.asset = ids.shape;
				tint.r = 1;
				layers.mask = 2;
			});
		});
		pages.update(rows, false);
		scene.update(planes, 1, false);
		expect(batch.count).toBe(1);
		expect(batch.layout.stride).toBe(3);
		expect(batch.attributes.data.subarray(0, 3)).toEqual(Float32Array.of(0, 0, 0.5));
	});

	it.each([AlphaMode.Mask, AlphaMode.Blend])('preserves tint alpha for material mode %i', async (mode) => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model(mode) } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.build();
		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Mesh, Position3, Tint], (mesh, _, tint) => {
				mesh.asset = shape;
				tint.r = 1;
				tint.a = 0.25;
			});
		});
		const pages = new MeshPages(store, world.registry);
		const scene = new SceneBatches(pages);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		pages.update(meshes.resolve(world), false);
		scene.update(planes, 1, true);
		const batch = scene.active[0];
		expect(batch.layout).toMatchObject({ rotation: -1, scale: -1, tint: 0, stride: 4 });
		expect(batch.attributes.data.subarray(0, 4)).toEqual(Float32Array.of(1, 0, 0, 0.25));
	});

	it('queues each changed batch once and retains it until uploads are consumed', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const ids = assets.register({ moving: 'moving.mesh', still: 'still.mesh' });
		await assets.preload(ids);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.build();
		world.revisions.enable();
		const pages = new MeshPages(store, world.registry);
		const scene = new SceneBatches(pages);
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
		pages.update(rows, false);
		scene.update(planes, 1, true);
		expect(scene.dirty).toHaveLength(2);
		const moving = scene.active.find((batch) => batch.model === store.get(ids.moving));
		scene.finishUploads();

		const positions = query().with(Position3, Tint).select(write(Position3));
		await world.execute([positions], (rows) =>
			rows.each((position) => {
				position.x = 0.25;
			})
		);
		pages.update(rows, false);
		scene.update(planes, 1, false);
		expect(scene.dirty).toEqual([moving]);
		pages.update(rows, false);
		scene.update(planes, 1, false);
		expect(scene.dirty).toEqual([moving]);
		scene.finishUploads();
		pages.update(rows, false);
		scene.update(planes, 1, true);
		expect(scene.dirty).toHaveLength(0);
	});

	it('retains clean buffers and updates a moved slot after removing an instance on another page', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const ids = assets.register({ shape: 'shape.mesh' });
		await assets.load(ids.shape);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.build();
		world.revisions.enable();
		const pages = new MeshPages(store, world.registry);
		const scene = new SceneBatches(pages);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		const rows = meshes.resolve(world);

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Mesh, Position3], (mesh) => {
				mesh.asset = ids.shape;
			});
		});
		pages.update(rows, false);
		scene.update(planes, 1, true);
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

		pages.update(rows, false);
		expect(scene.update(planes, 1, true)).toBe(true);
		expect(scene.active).toEqual([batch]);
		expect(batch.count).toBe(2);
		expect(batch.layout).toMatchObject({ rotation: -1, scale: 0, tint: 3, stride: 6 });
		expect(batch.attributes.data.subarray(0, 6)).toEqual(Float32Array.of(1, 1, 1, 1, 1, 1));
		expect(batch.tintedCount).toBe(1);
		expect(batch.mirroredCount).toBe(1);

		for (const stream of [batch.positions, batch.attributes]) {
			stream.start = Infinity;
			stream.end = 0;
		}

		pages.update(rows, false);
		expect(scene.update(planes, 1, false)).toBe(false);
		expect(batch.positions.end).toBe(0);
		expect(batch.attributes.end).toBe(0);

		const uncolored = query().with(Mesh).without(Tint).select(Entity);
		await world.execute([uncolored, EntityCommands], (models, commands) => {
			models.each((entity) => commands.destroy(entity.id));
		});
		pages.update(rows, false);
		scene.update(planes, 1, false);
		expect(scene.active).toEqual([batch]);
		expect(batch.count).toBe(1);
		expect(batch.tintedCount).toBe(1);
		expect(batch.mirroredCount).toBe(1);
		const revision = scene.batchRevision;
		expect(batch.positions.data[0]).toBe(0.25);
		expect(batch.attributes.data[3]).toBe(0.5);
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
		pages.update(rows, false);
		scene.update(planes, 1, false);
		expect(batch.positions.data[0]).toBe(0.5);
		expect(batch.attributes.end).toBe(0);
		expect(scene.batchRevision).toBe(revision);

		await world.execute([query().with(Scale3).select(write(Scale3))], (scales) => {
			scales.each((scale) => {
				scale.x = 1;
			});
		});
		pages.update(rows, false);
		scene.update(planes, 1, false);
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
		pages.update(rows, false);
		scene.update(planes, 1, false);
		expect(batch.count).toBe(1);
		expect(batch.tintedCount).toBe(0);
		expect(batch.mirroredCount).toBe(0);
		expect(scene.batchRevision).toBeGreaterThan(revision);
		expect(instanceVariant(batch)).toBe(TRANSLATION_VARIANT);
		expect(batch.layout.stride).toBe(0);
		expect(batch.attributes.data.length).toBe(0);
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
			.addPlugin(Graphics)
			.build();
		world.revisions.enable();
		const pages = new MeshPages(store, world.registry);
		const scene = new SceneBatches(pages);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		const rows = meshes.resolve(world);

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Position3, Mesh, RenderLayers], (_position, mesh, layers) => {
				mesh.asset = ids.first;
				layers.mask = 1;
			});
		});
		pages.update(rows, false);
		scene.update(planes, 1, true);
		expect(scene.active).toHaveLength(1);
		await assets.load(ids.spare);
		pages.update(rows, false);
		expect(scene.update(planes, 1, false)).toBe(false);
		pages.update(rows, false);
		scene.update(planes, 2, false);
		expect(scene.active).toHaveLength(0);
		pages.update(rows, false);
		scene.update(planes, 1, false);
		expect(scene.active).toHaveLength(1);

		const shifted = identity();
		shifted[12] = 3;
		frustumPlanes(planes, shifted);
		pages.update(rows, false);
		scene.update(planes, 1, true);
		expect(scene.active).toHaveLength(0);
		frustumPlanes(planes, identity());
		pages.update(rows, false);
		scene.update(planes, 1, true);
		expect(scene.active).toHaveLength(1);

		await world.execute([query().with(Mesh).select(write(Mesh))], (meshes) => {
			meshes.each((mesh) => {
				mesh.asset = ids.second;
			});
		});
		pages.update(rows, false);
		scene.update(planes, 1, false);
		expect(scene.active).toHaveLength(0);
		await assets.load(ids.second);
		pages.update(rows, false);
		scene.update(planes, 1, false);
		expect(scene.active[0]?.model).toBe(store.get(ids.second));
		const old = scene.active[0].model;
		assets.unload(ids.second);
		scene.release(old);
		pages.update(rows, false);
		scene.update(planes, 1, false);
		expect(scene.active).toHaveLength(0);
		await assets.load(ids.second);
		pages.update(rows, false);
		scene.update(planes, 1, false);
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
			.addPlugin(Graphics)
			.build();
		world.revisions.enable();
		const pages = new MeshPages(store, world.registry);
		const scene = new SceneBatches(pages);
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
		pages.update(rows, false);
		scene.update(planes, 1, true);
		expect(scene.active[0].count).toBe(128);
		expect(scene.active[0].positions.data[0]).toBe(0);

		const shifted = identity();
		shifted[12] = -6;
		frustumPlanes(planes, shifted);
		pages.update(rows, false);
		scene.update(planes, 1, true);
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
		pages.update(rows, false);
		scene.update(planes, 1, false);
		expect(scene.active[0].count).toBe(256);

		await world.execute(
			[query().with(Mesh, Position3).select(write(Position3))],
			(positions) => {
				positions.each((position) => {
					position.x = 9;
				});
			}
		);
		pages.update(rows, false);
		scene.update(planes, 1, false);
		expect(scene.active).toHaveLength(0);
	});

	it('rechecks an off-center model when only its rotation changes', async () => {
		using assets = new AssetManager('https://example.test/');
		const shape = { ...model(), bounds: { min: [-0.125, 0, -0.125], max: [0.125, 4, 0.125] } as const };
		const store = assets.addLoaders({ mesh: { load: async () => shape } });
		const { tree } = assets.register({ tree: 'tree.mesh' });
		await assets.load(tree);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.build();
		world.revisions.enable();
		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Mesh, Position3, Rotation3], (mesh, position, rotation) => {
				mesh.asset = tree;
				position.x = 2;
				rotation.w = 1;
			});
		});

		const pages = new MeshPages(store, world.registry);
		const scene = new SceneBatches(pages);
		const rows = meshes.resolve(world);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		pages.update(rows, false);
		scene.update(planes, 1, true);
		expect(scene.active).toHaveLength(0);

		const rotations = query().with(Rotation3).select(write(Rotation3));
		const rotate = async (z: number) => {
			await world.execute([rotations], (batches) => {
				for (const [, rotation] of batches) {
					rotation.z[0] = z;
					rotation.w[0] = Math.SQRT1_2;
				}
			});
			pages.update(rows, false);
			scene.update(planes, 1, false);
		};

		await rotate(Math.SQRT1_2);
		expect(scene.active[0]?.count).toBe(1);
		await rotate(-Math.SQRT1_2);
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
			.addPlugin(Graphics)
			.addPlugin(Spatial3([spatial]))
			.build();
		const index = world.resources.get(spatial);
		const visibility = new FrustumQueryBatch3();
		const pages = new MeshPages(store, world.registry);
		const left = new SceneBatches(pages);
		const right = new SceneBatches(pages);
		const rows = meshes.resolve(world);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		const other = new Float32Array(FRUSTUM_PLANE_FLOATS);
		const shifted = identity();
		shifted[12] = -6;
		frustumPlanes(planes, identity());
		frustumPlanes(other, shifted);

		const update = (changed: boolean, rightLayers = 1) => {
			visibility.prepare(index, [
				{ planes, padding: left.padding },
				{ planes: other, padding: right.padding }
			]);
			visibility.finish();
			pages.update(rows, false, undefined, visibility.result(0));
			left.update(planes, 1, changed, undefined, undefined, visibility.result(0));
			right.update(other, rightLayers, changed, undefined, undefined, visibility.result(1));
		};

		await world.execute([EntityCommands], (commands) => {
			commands.spawn(4, [Mesh, Position3, Scale3, RenderLayers], (mesh, p, scale, layers, row) => {
				mesh.asset = shape;
				p.x = row < 2 ? 1.125 : 6;
				// Both spheres intersect the left view. Only the mirrored box reaches it.
				scale.x = row === 0 ? -3 : row === 1 ? 2 : 1;
				scale.y = scale.z = 1;
				layers.mask = row === 3 ? 2 : 1;
			});
			commands.spawn([SpatialStatic, Mesh, Position3], (mesh) => {
				mesh.asset = shape;
			});
		});
		await world.tick();
		expect(index.count).toBe(5);
		update(true);
		expect(left.active[0].count).toBe(2);
		expect(left.active[0].mirroredCount).toBe(1);
		expect(right.active[0].count).toBe(1);
		// After the initial radius is known, unchanged views reuse both results.
		update(false);
		const reset = vi.spyOn(visibility.result(0), 'reset');
		update(false);
		expect(reset).not.toHaveBeenCalled();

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
		update(false);
		expect(reset).toHaveBeenCalledOnce();
		expect(index.count).toBe(4);
		expect(left.active[0].count).toBe(2);
		expect(left.active[0].mirroredCount).toBe(0);
		expect(right.active[0].count).toBe(1);
		expect(right.active[0].mirroredCount).toBe(1);
		update(false, 3);
		expect(right.active[0].count).toBe(2);
	});

	it('keeps a growing mesh visible when it outgrows the prepared visibility padding', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		const spatial = spatialIndex3(PackedGrid3, gridOptions, MeshSpatialSource);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.addPlugin(Spatial3([spatial]))
			.build();
		const index = world.resources.get(spatial);
		const pages = new MeshPages(store, world.registry);
		const scene = new SceneBatches(pages);
		const visibility = new FrustumQueryBatch3();
		const rows = meshes.resolve(world);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		const update = () => {
			visibility.prepare(index, [{ planes, padding: scene.padding }]);
			visibility.finish();
			pages.update(rows, false, undefined, visibility.result(0));
			scene.update(planes, 1, true, undefined, undefined, visibility.result(0));
		};
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(2, [Mesh, Position3], (mesh, p, row) => {
				mesh.asset = shape;
				p.x = row * 6;
			});
			commands.spawn([Mesh, Position3, Scale3], (mesh, p, scale) => {
				mesh.asset = shape;
				p.x = 1.1875;
				scale.x = scale.y = scale.z = 1;
			});
		});
		await world.tick();
		update();
		expect(scene.active[0].count).toBe(1);

		const coverage = vi.spyOn(visibility.result(0), 'findPage');
		const scales = query().with(Scale3).select(write(Scale3));
		await world.execute([scales], (batches) => {
			for (const [, scale] of batches) {
				scale.x[0] = 4;
			}
		});
		await world.tick();
		update();
		expect(scene.active[0].count).toBe(2);
		expect(coverage.mock.results.some(({ value }) => value === undefined)).toBe(true);
		coverage.mockClear();
		update();
		expect(scene.active[0].count).toBe(2);
		expect(coverage).toHaveBeenCalled();
		expect(coverage.mock.results.every(({ value }) => value !== undefined)).toBe(true);
	});

	it('keeps oversized unindexed meshes visible without widening the shared frustum', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(PackedGrid3, gridOptions))
			.build();
		const index = world.resources.get(SpatialIndex3);
		const pages = new MeshPages(store, world.registry);
		const scene = new SceneBatches(pages);
		const visibility = new FrustumQueryBatch3();
		const rows = meshes.resolve(world);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		const update = () => {
			visibility.prepare(index, [{ planes, padding: scene.padding }]);
			visibility.finish();
			const hits = visibility.result(0);
			pages.update(rows, false, undefined, hits);
			scene.update(planes, 1, true, undefined, undefined, hits);
			return hits;
		};

		await world.execute([EntityCommands], (commands) => {
			// Its center is outside the camera, but its scaled sphere reaches into view.
			commands.spawn([Mesh, Position3, Scale3], (mesh, position, scale) => {
				mesh.asset = shape;
				position.x = 6;
				scale.x = scale.y = scale.z = 100;
			});
			commands.spawn(64, [Mesh, Position3, Aabb3], (mesh, position, box, row) => {
				mesh.asset = shape;
				position.x = box.minX = box.maxX = row === 0 ? 1.05 : 6;
			});
		});
		await world.tick();

		// The initial zero-padding query misses every indexed center. Coverage
		// must still supply the radius for the next query, including on a miss.
		expect(update().count).toBe(0);
		expect(scene.active[0].count).toBe(2);
		expect(scene.padding).toBeCloseTo(Math.hypot(0.05, 0.05));
		const hits = update();
		expect(hits.rowCount).toBe(1);
		expect(hits.rows[0]).toBe(0);
		expect(scene.active[0].count).toBe(2);

		// Removing every indexed mesh leaves the direct path active.
		const indexed = query().with(Aabb3).select(Entity);
		await world.execute([indexed, EntityCommands], (batches, commands) => {
			for (const [count, ids] of batches) {
				for (let row = 0; row < count; row++) {
					commands.destroy(ids[row]);
				}
			}
		});
		await world.tick();
		update();
		expect(scene.padding).toBe(0);
		expect(scene.active[0].count).toBe(1);
	});

	it('keeps unindexed meshes and empty category masks visible beside gameplay bounds', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(PackedGrid3, gridOptions))
			.build();
		const index = world.resources.get(SpatialIndex3);
		const pages = new MeshPages(store, world.registry);
		const scene = new SceneBatches(pages);
		const visibility = new FrustumQueryBatch3();
		const rows = meshes.resolve(world);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		const update = () => {
			visibility.prepare(index, [{ planes, padding: scene.padding }]);
			visibility.finish();
			pages.update(rows, false, undefined, visibility.result(0));
			scene.update(planes, 1, true, undefined, undefined, visibility.result(0));
		};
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
		update();
		expect(scene.active[0].count).toBe(34);
		const shifted = identity();
		shifted[12] = -6;
		frustumPlanes(planes, shifted);
		update();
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
			update();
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
			.addPlugin(Graphics)
			.build();
		world.revisions.enable();
		const pages = new MeshPages(store, world.registry, lods);
		const scene = new SceneBatches(pages);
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
			pages.update(rows, false);
			scene.update(planes, 1, true, undefined, projection);
			expect(scene.active[0]?.model).toBe(store.get(wanted));
		}

		projection.perspective = true;
		projection.view[14] = -3;
		projection.pixelsPerUnit = 250;
		pages.update(rows, false);
		scene.update(planes, 1, true, undefined, projection);
		expect(scene.active[0]?.model).toBe(store.get(ids.low));
		await world.execute([query().with(Scale3).select(write(Scale3))], (scales) => {
			scales.each((scale) => {
				scale.x = 2;
			});
		});
		pages.update(rows, false);
		scene.update(planes, 1, false, undefined, projection);
		expect(scene.active[0]?.model).toBe(store.get(ids.base));
	});

	it('switches LODs for a moving camera and falls back when a preferred model is unavailable', async () => {
		using assets = new AssetManager('https://example.test/');
		const levels = new Map<string, ModelAsset>([
			['/low.mesh', { ...model(), bounds: { min: [-0.5, 0, 0], max: [0, 0.25, 0] } }],
			['/lowest.mesh', { ...model(), bounds: { min: [0, 0, 0], max: [0.5, 0.25, 0] } }]
		]);
		const store = assets.addLoaders({ mesh: { load: async (url: URL) => levels.get(url.pathname) ?? model() } });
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
			.addPlugin(Graphics)
			.build();
		world.revisions.enable();
		let uploading: ModelAsset | undefined;
		const pages = new MeshPages(store, world.registry, lods, (model) => model !== uploading);
		const scene = new SceneBatches(pages);
		const rows = meshes.resolve(world);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		const eye = new Float32Array([0, 0, 12]);

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Mesh, Position3], (mesh) => {
				mesh.asset = ids.base;
			});
		});
		pages.update(rows, false);
		scene.update(planes, 1, true, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.base));
		await assets.load(ids.low);
		pages.update(rows, false);
		scene.update(planes, 1, false, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.low));
		const combined = { min: [-0.5, -0.05, 0], max: [0.05, 0.25, 0] };
		expect(pages.selections[ids.base].bounds).toEqual(combined);
		await assets.load(ids.lowest);
		uploading = store.get(ids.lowest);
		pages.update(rows, false);
		scene.update(planes, 1, false, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.low));
		expect(pages.selections[ids.base].bounds).toEqual(combined);
		uploading = undefined;
		pages.update(rows, true);
		scene.update(planes, 1, false, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.lowest));
		expect(pages.selections[ids.base].bounds.max).toEqual([0.5, 0.25, 0]);
		expect(store.get(ids.base)?.bounds).toEqual(model().bounds);
		expect(scene.active).toHaveLength(1);
		const batch = scene.active[0];

		for (const stream of [batch.positions, batch.attributes]) {
			stream.start = Infinity;
			stream.end = 0;
		}

		const { unrelated } = assets.register({ unrelated: 'unrelated.mesh' });
		await assets.load(unrelated);
		pages.update(rows, false);
		scene.update(planes, 1, false, eye);
		expect(scene.active).toEqual([batch]);
		expect(batch.positions.end).toBe(0);
		expect(batch.attributes.end).toBe(0);

		eye[2] = 8;
		pages.update(rows, false);
		scene.update(planes, 1, true, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.low));
		eye[2] = 0;
		pages.update(rows, false);
		scene.update(planes, 1, true, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.base));

		const meshIds = query().with(Mesh).select(write(Mesh));
		eye[2] = 12;
		await world.execute([meshIds], (meshes) =>
			meshes.each((mesh) => {
				mesh.asset = ids.low;
			})
		);
		pages.update(rows, false);
		scene.update(planes, 1, true, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.lowest));
		await world.execute([meshIds], (meshes) =>
			meshes.each((mesh) => {
				mesh.asset = ids.parent;
			})
		);
		pages.update(rows, false);
		scene.update(planes, 1, false, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.low));
		const unloaded = store.get(ids.lowest)!;
		assets.unload(ids.lowest);
		scene.release(unloaded);
		pages.update(rows, false);
		scene.update(planes, 1, false, eye);
		await world.execute([meshIds], (meshes) =>
			meshes.each((mesh) => {
				mesh.asset = ids.low;
			})
		);
		pages.update(rows, false);
		scene.update(planes, 1, false, eye);
		expect(scene.active[0]?.model).toBe(store.get(ids.low));
	});
});

describe('single-threaded spatial extraction', () => {
	it('packs uniform pages only while both position and tint change', async ({ onTestFinished }) => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = await assets.preload({ shape: 'shape.mesh' });
		const spatial = spatialIndex3(PackedGrid3, gridOptions, MeshSpatialSource);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.addPlugin(Spatial3([spatial]))
			.build();
		world.revisions.enable();
		const count = 65_536;
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(count, [Mesh, Position3, Tint], (mesh, _, tint) => {
				mesh.asset = shape;
				tint.b = 0.25;
			});
		});

		const pages = new MeshPages(store, world.registry);
		const scene = new SceneBatches(pages, true);
		const rows = meshes.resolve(world);
		const visibility = new FrustumQueryBatch3();
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		const update = async () => {
			await world.tick();
			visibility.prepare(world.resources.get(spatial), [{ planes, padding: 1 }]);
			visibility.finish();
			const hits = visibility.result(0);
			pages.update(rows, false, undefined, hits);
			scene.update(planes, 1, false, undefined, undefined, hits);
			scene.finishUploads();
		};
		await update();
		const pack = vi.spyOn(LocalExtraction.prototype, 'pack');
		onTestFinished(() => pack.mockRestore());

		const positions = query().with(Mesh, Position3).select(write(Position3));
		const tints = query().with(Mesh, Tint).select(write(Tint));
		const move = (x: number) => world.execute([positions], (batches) => {
			for (const [length, p] of batches) {
				for (let row = 0; row < length; row++) {
					p.x[row] = x;
				}
			}
		});
		const recolor = (blue: number) => world.execute([tints], (batches) => {
			for (const [length, tint] of batches) {
				for (let row = 0; row < length; row++) {
					tint.b[row] = blue;
				}
			}
		});

		await move(0.25);
		await recolor(0.75);
		await update();
		expect(pack).toHaveBeenCalledTimes(1);
		const batch = scene.active[0];
		expect(batch.count).toBe(count);
		expect(batch.positions.data[0]).toBe(0.25);
		expect(batch.attributes.data[batch.layout.tint + 2]).toBe(0.75);

		await move(0.5);
		await update();
		expect(pack).toHaveBeenCalledTimes(1);
		expect(batch.count).toBe(count);
		expect(batch.positions.data[0]).toBe(0.5);
		expect(batch.attributes.data[batch.layout.tint + 2]).toBe(0.75);

		await recolor(1);
		await update();
		expect(pack).toHaveBeenCalledTimes(1);
		expect(batch.positions.data[0]).toBe(0.5);
		expect(batch.attributes.data[batch.layout.tint + 2]).toBe(1);
	});

	it('chooses per camera and restores incremental slots when visibility grows', async ({ onTestFinished }) => {
		const pack = vi.spyOn(LocalExtraction.prototype, 'pack');
		onTestFinished(() => pack.mockRestore());
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model(AlphaMode.Blend) } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		const spatial = spatialIndex3(PackedGrid3, gridOptions, MeshSpatialSource);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.addPlugin(Spatial3([spatial]))
			.build();
		world.revisions.enable();
		const count = 65_536;
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(count, [Mesh, Position3, Scale3, RenderLayers, Tint], (mesh, p, scale, layers, tint, i) => {
				mesh.asset = shape;
				p.x = i < 2 ? 1.125 : i === 2 ? 0 : 6;
				scale.x = i === 0 ? -3 : i === 1 ? 2 : 1;
				scale.y = scale.z = 1;
				layers.mask = i === 2 ? 2 : 1;
				tint.b = 0.25;
			});
			commands.spawn([SpatialStatic, Mesh, Position3], (mesh, p) => {
				mesh.asset = shape;
				p.x = 0.5;
			});
		});
		await world.tick();

		const index = world.resources.get(spatial);
		const visibility = new FrustumQueryBatch3();
		const pages = new MeshPages(store, world.registry);
		const left = new SceneBatches(pages, true);
		const right = new SceneBatches(pages, true);
		const rows = meshes.resolve(world);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		const other = new Float32Array(FRUSTUM_PLANE_FLOATS);
		const shifted = identity();
		shifted[12] = -6;
		frustumPlanes(planes, identity());
		frustumPlanes(other, shifted);
		const update = (mask = 1, padding = 1) => {
			visibility.prepare(index, [{ planes, padding }, { planes: other, padding }]);
			visibility.finish();
			pages.update(rows, false, undefined, visibility.result(0));
			right.update(other, 1, false, undefined, undefined, visibility.result(1));

			return left.update(planes, mask, false, undefined, undefined, visibility.result(0));
		};
		const positions = query().with(Scale3, Position3).select(write(Position3));
		const move = async (visible: number) => {
			await world.execute([positions], (batches) => {
				let cursor = 0;
				for (const [length, p] of batches) {
					for (let i = 0; i < length; i++) {
						p.x[i] = cursor++ < visible ? 0 : 6;
					}
				}
			});
			await world.tick();
		};

		expect(update()).toBe(true);
		expect(pack).toHaveBeenCalledTimes(1);
		expect(right.active[0].count).toBe(count - 3);
		const batch = left.active[0];
		expect(batch.count).toBe(2);
		expect(left.blended.has(batch)).toBe(true);
		expect(batch.mirroredCount).toBe(1);
		expect(batch.tintedCount).toBe(1);
		expect(batch.positions.data[0]).toBe(0.5);
		expect(batch.positions.data[3]).toBe(1.125);
		expect(batch.attributes.data[batch.layout.tint + 2]).toBe(1);
		expect(batch.attributes.data[batch.layout.stride + batch.layout.tint + 2]).toBe(0.25);
		left.finishUploads();
		expect(update()).toBe(false);
		expect(left.dirty).toHaveLength(0);
		expect(pack).toHaveBeenCalledTimes(1);

		await move(128);
		update();
		expect(pack).toHaveBeenCalledTimes(2);
		expect(batch.count).toBe(128);
		expect(batch.positions.data[0]).toBe(0.5);
		expect(batch.positions.start).toBe(3);
		expect(batch.attributes.data[batch.layout.tint + 2]).toBe(1);
		update(2);
		expect(batch.count).toBe(2);
		expect(batch.mirroredCount).toBe(0);

		// In the overlap between cutoffs, keep the current layout in either direction.
		await move(Math.floor(count / 5));
		update();
		expect(preferLocalPacking(pages, visibility.result(0), false, false)).toBe(false);
		expect(preferLocalPacking(pages, visibility.result(0), false, true)).toBe(true);
		expect(batch.count).toBe(Math.floor(count / 5));

		await move(count);
		update();
		expect(left.active[0].count).toBe(count);
		expect(right.active).toHaveLength(0);
		await move(0);
		update();
		expect(left.active[0].count).toBe(1);
		expect(left.active[0].positions.data[0]).toBe(0.5);
		expect(right.active[0].count).toBe(count - 1);

		// A point-only query cannot reject the mirrored mesh that straddles the frustum edge.
		await world.execute([positions], (batches) => {
			for (const [, p] of batches) {
				p.x[0] = 1.125;
				break;
			}
		});
		await world.tick();
		update(1, 0);
		expect(preferLocalPacking(pages, visibility.result(0), true, true)).toBe(false);
		expect(left.active[0].count).toBe(2);
		expect(left.active[0].mirroredCount).toBe(1);
	});

	it('selects distance LODs for whole pages and boundary rows and keeps projected LODs incremental', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const ids = assets.register({ shape: 'shape.mesh', low: 'low.mesh' });
		const lods = registerModelLods(assets, [
			{ model: 'shape.mesh', levels: [{ model: 'low.mesh', distance: 5 }] }
		]);
		await assets.preload(ids);
		const spatial = spatialIndex3(PackedGrid3, gridOptions, MeshSpatialSource);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.addPlugin(Spatial3([spatial]))
			.build();
		world.revisions.enable();
		const count = 65_536;
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(count, [Mesh, Position3], (mesh, p, i) => {
				mesh.asset = ids.shape;
				p.x = i === 0 ? 0.25 : 0;
			});
		});
		await world.tick();

		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, identity());
		const visibility = new FrustumQueryBatch3();
		visibility.prepare(world.resources.get(spatial), [{ planes, padding: 1 }]);
		visibility.finish();
		const hits = visibility.result(0)!;
		const pages = new MeshPages(store, world.registry, lods);
		const scene = new SceneBatches(pages, true);
		pages.update(meshes.resolve(world), false, undefined, hits);
		expect(preferLocalPacking(pages, hits, true, false)).toBe(true);
		const update = (x: number) => scene.update(planes, 1, true, Float32Array.of(x, 0, 0), undefined, hits);
		update(10);
		expect(scene.active[0].model).toBe(store.get(ids.low));
		expect(scene.active[0].count).toBe(count);
		update(5);
		expect(scene.active.find((b) => b.model === store.get(ids.low))?.count).toBe(count - 1);
		expect(scene.active.find((b) => b.model === store.get(ids.shape))?.count).toBe(1);
		update(0);
		expect(scene.active[0].model).toBe(store.get(ids.shape));
		expect(scene.active[0].count).toBe(count);

		pages.dirtyCount = count / 3;
		expect(preferLocalPacking(pages, hits, false, false)).toBe(false);
		expect(preferLocalPacking(pages, hits, false, true)).toBe(true);
		pages.dirtyCount = 1;
		expect(preferLocalPacking(pages, hits, false, true)).toBe(false);
		pages.projected = true;
		expect(preferLocalPacking(pages, hits, true, true)).toBe(false);
	});
});

function extractionFrames(
	plan: InstanceExtraction,
	pages: MeshPages,
	rows: ReturnType<typeof meshes.resolve>,
	cameras: CameraView[],
	shadows = false
) {
	const worker = new InstanceExtraction();
	const sync = () => {
		const change = plan.drainChanges();
		if (change) {
			worker.applyChanges(structuredClone(change));
		}
	};
	return (views = cameras) => {
		pages.update(rows, false, undefined, undefined, shadows);
		plan.prepare(pages, rows, views, 8);
		for (const view of views) {
			view.prepareScene(undefined, !!plan.layers);
		}

		// Count in reverse order and pack in forward order, just as independent jobs can.
		sync();
		for (let i = plan.length - 1; i >= 0; i--) {
			worker.at(i)!.count(rows);
		}
		plan.prefix();
		sync();
		for (let i = 0; i < plan.length; i++) {
			worker.at(i)!.pack(rows, pages.clips, pages.now);
		}
		views.forEach((view, i) => view.finishScene(true, plan.layers, i));
		return plan.length;
	};
}

describe('page visibility', () => {
	it('packs independent animation clocks from worker snapshots and clears stale frame addresses', async () => {
		const clip = {
			name: 'Walk',
			duration: 1,
			tracks: [{
				node: 0,
				channel: AnimationChannel.Translation,
				interpolation: Interpolation.Linear,
				times: Float32Array.of(0, 1),
				values: Float32Array.of(0, 0, 0, 0.1, 0, 0)
			}]
		};
		const step = {
			...clip,
			name: 'Step',
			tracks: [{
				...clip.tracks[0],
				interpolation: Interpolation.Step,
				times: Float32Array.of(0, 0.25, 1),
				values: Float32Array.of(0, 0, 0, 0.2, 0, 0, 0.1, 0, 0)
			}]
		};
		const shape = { ...model(), clips: [clip, step] };
		ModelRig.prepare(shape, [{}]);
		bakeBones(shape, ['Walk', 'Step'], 2);

		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => shape } });
		const ids = assets.register({ shape: 'shape.mesh' });
		await assets.preload(ids);

		const library = new ClipLibrary();
		const replica = new ClipLibrary();
		const walk = 2;
		const jump = 3;
		const atlas = modelAnimations.get(shape)!;
		ClipLibrary.set(library, walk, ids.shape, 1, atlas.clips.get(clip));
		ClipLibrary.set(library, jump, ids.shape, 1, atlas.clips.get(step));
		replica.applyChanges(structuredClone(library.drainChanges()!));

		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.build();
		world.revisions.enable();
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(200_000, [Mesh, Position3, Animation], (mesh, _, animation, row) => {
				mesh.asset = ids.shape;
				animation.activeClip = row === 2 ? jump : walk;
				animation.loop = row % 2 === 1;
				animation.speed = animation.loop ? -1 : 1;
			});
		});

		const pages = new MeshPages(store, world.registry);
		const view = new CameraView(NIL_ID, new SceneBatches(pages), false);
		frustumPlanes(view.planes, identity());
		const update = extractionFrames(new InstanceExtraction(), pages, meshes.resolve(world), [view]);
		pages.clips = ClipLibrary.storage(replica);
		pages.now = 0.25;
		expect(update()).toBeGreaterThan(1);
		expect(pages.selections[ids.shape].bounds).toEqual(atlas.bounds);
		const first = () => [...view.batches[0].attributes.data.subarray(0, 6)];
		expect(first()).toEqual([3, 6, 0.5, 6, 9, 0.5]);
		const jumpX = () => atlas.samples[view.batches[0].attributes.data[6] * 4 + 3];
		expect(jumpX()).toBeCloseTo(0.2);

		pages.now = 0.249;
		update();
		expect(jumpX()).toBe(0);

		pages.now = 2;
		update();
		expect(first()).toEqual([9, 9, 0, 3, 3, 0]);
		expect(jumpX()).toBeCloseTo(0.1);

		ClipLibrary.set(library, walk, 0, 0);
		replica.applyChanges(structuredClone(library.drainChanges()!));
		pages.clips = ClipLibrary.storage(replica);
		update();
		expect(first()).toEqual([0, 0, 0, 0, 0, 0]);
	});

	it('checks the expanded perspective corners when a camera turns near large meshes', () => {
		const projection = identity();
		perspective(projection, 1, Math.PI / 2, 0.1, 10);
		const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
		frustumPlanes(planes, projection);
		const cached = Float64Array.from(planes);
		for (let i = 3; i < cached.length; i += 4) {
			cached[i] += 0.2;
		}

		const rotation = identity();
		const rotated = identity();
		compose(rotation, 0, 0, 0, 0, Math.sin(0.005), 0, Math.cos(0.005));
		multiply(rotated, projection, rotation);
		frustumPlanes(planes, rotated);
		expect(containsFrustum(cached, planes, 0)).toBe(true);
		expect(containsFrustum(cached, planes, 5)).toBe(false);

		// A degenerate near/far intersection cannot prove containment.
		planes.fill(0, 16);
		expect(containsFrustum(cached, planes, 0)).toBe(false);
	});

	it('uses the coarser LOD at exact thresholds and falls back for a straddling box', () => {
		const selection = {
			base: 1,
			bounds: model().bounds,
			baseRadius: 0,
			projected: false,
			radius: 0,
			alternatives: [{ threshold: 25, model: 2 }, { threshold: 100, model: 3 }]
		};
		const eye = Float32Array.of(1, 2, 3);
		const bounds = Float64Array.of(4, 6, 3, 4, 6, 3);
		expect(pageLod(bounds, eye, selection)).toBe(1);
		bounds[0] = 3;
		expect(pageLod(bounds, eye, selection)).toBe(-1);
		bounds.set([-5, -6, 3, -5, -6, 3]);
		expect(pageLod(bounds, eye, selection)).toBe(2);
		bounds.set([-1, -1, -1, 1, 1, 1]);
		expect(pageLod(bounds, undefined, selection)).toBe(0);
		expect(pageLod(bounds, eye, { ...selection, projected: true })).toBe(-1);
	});

	it('reclassifies an entire page when one row moves, changes mesh or touches a distance threshold', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const ids = assets.register({ shape: 'shape.mesh', low: 'low.mesh', other: 'other.mesh' });
		const lods = registerModelLods(assets, [
			{ model: 'shape.mesh', levels: [{ model: 'low.mesh', distance: 0.5 }] }
		]);
		await assets.preload(ids);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.build();
		world.revisions.enable();
		const count = 200_000;
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(count, [Mesh, Position3, Scale3], (mesh, _, scale, row) => {
				mesh.asset = ids.shape;
				scale.x = row % 2 ? -1 : 1;
				scale.y = scale.z = 1;
			});
		});

		const pages = new MeshPages(store, world.registry, lods);
		const view = new CameraView(NIL_ID, new SceneBatches(pages), false);
		frustumPlanes(view.planes, identity());
		const plan = new InstanceExtraction();
		const update = extractionFrames(plan, pages, meshes.resolve(world), [view]);
		const visible = (id: number) => view.batches.find((batch) => batch.model === store.get(id))?.count ?? 0;
		const firstChoice = () => plan.layers![1].ranges[Range.Model];
		const edit = query().with(Mesh, Position3).select(write(Mesh), write(Position3));
		const change = async (x: number, lastX: number, lastAsset: number) => {
			await world.execute([edit], (batches) => {
				for (const [size, mesh, position] of batches) {
					for (let row = 0; row < size; row++) {
						position.x[row] = row === size - 1 ? lastX : x;
					}
					mesh.asset[size - 1] = lastAsset;
					break;
				}
			});
			update();
		};

		update();
		const first = pages.moving.pages[0];
		const base = pages.selections[ids.shape];
		expect(firstChoice()).toBe(base.base);
		expect(visible(ids.shape)).toBe(count);
		expect(view.batches[0].mirroredCount).toBe(count / 2);

		await change(0.75, 0.75, ids.shape);
		expect(firstChoice()).toBe(base.alternatives[0].model);
		expect(visible(ids.low)).toBe(first.count);
		await change(0, 0.5, ids.shape);
		expect(firstChoice()).toBe(0);
		expect(visible(ids.low)).toBe(1);
		await change(0, 0, ids.other);
		expect(first.uniformAsset).toBe(-1);
		expect(visible(ids.other)).toBe(1);
		expect(visible(ids.shape)).toBe(count - 1);

		// The first rows all miss, but the last sphere still intersects the frustum.
		await change(4, 1.05, ids.shape);
		expect(firstChoice()).toBe(0);
		expect(visible(ids.low)).toBe(1);
		await change(4, 4, ids.shape);
		expect(firstChoice()).toBe(-1);
		expect(visible(ids.low)).toBe(0);
		expect(visible(ids.shape)).toBe(count - first.count);
		await change(0, 0, ids.shape);
		expect(firstChoice()).toBe(pages.selections[ids.shape].base);
		expect(visible(ids.shape)).toBe(count);
	});
});

describe('compact instance extraction', () => {
	it('keeps projected LOD choices separate across cameras and worker partitions', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const ids = assets.register({ base: 'base.mesh', low: 'low.mesh' });
		const lods = registerModelLods(assets, [
			{ model: 'base.mesh', levels: [{ model: 'low.mesh', maxProjectedDiameter: 10 }] }
		]);
		await assets.preload(ids);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.build();
		world.revisions.enable();
		const count = 100_000;
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(count, [Mesh, Position3], (mesh) => {
				mesh.asset = ids.base;
			});
		});

		const pages = new MeshPages(store, world.registry, lods);
		const views = [0, 1].map(() => {
			const view = new CameraView(NIL_ID, new SceneBatches(pages), false);
			vi.spyOn(view, 'changed', 'get').mockReturnValue(true);
			frustumPlanes(view.planes, identity());
			return view;
		});
		const update = extractionFrames(new InstanceExtraction(), pages, meshes.resolve(world), views);
		const [first, second] = views;
		Object.assign(second.lodProjection, { pixelsPerUnit: 250, perspective: true });
		second.lodProjection.view[14] = -3;

		for (const [pixels, wanted] of [
			[160, ids.base],
			[135, ids.base],
			[120, ids.low],
			[145, ids.low],
			[170, ids.base]
		]) {
			Object.assign(first.lodProjection, { pixelsPerUnit: pixels });
			expect(update()).toBeGreaterThan(1);
			expect(first.batches[0].model).toBe(store.get(wanted));
			expect(first.batches[0].count).toBe(count);
			expect(second.batches[0].model).toBe(store.get(ids.low));
			expect(second.batches[0].count).toBe(count);
		}
	});

	it('releases temporary columns when workers can pack into the upload buffer', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.build();
		world.revisions.enable();
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(200_000, [Mesh, Position3, Rotation3, Tint], (mesh, _, rotation, tint) => {
				mesh.asset = shape;
				rotation.w = 1;
				tint.g = 0.25;
			});
		});

		const pages = new MeshPages(store, world.registry);
		const view = new CameraView(NIL_ID, new SceneBatches(pages), false);
		frustumPlanes(view.planes, identity());
		const plan = new InstanceExtraction();
		const update = extractionFrames(plan, pages, meshes.resolve(world), [view]);
		expect(update()).toBeGreaterThan(1);
		const batch = view.batches[0];
		const moving = plan.layers![1];
		expect(moving.chosen.BYTES_PER_ELEMENT).toBe(1);
		expect(moving.rows.length).toBe(0);
		expect(moving.streams[1].length).toBeGreaterThanOrEqual(7 * batch.count);
		expect(batch.layout).toMatchObject({ rotation: 0, scale: -1, tint: 4, stride: 7 });
		expect(batch.attributes.data.subarray(0, 7)).toEqual(Float32Array.of(0, 0, 0, 1, 0, 0.25, 0));
		using arena = new InstanceArena({
			maxBufferSize: 1 << 26,
			create: (size) => size,
			write: () => {},
			destroy: () => {}
		});
		const allocation = arena.stage(batch);
		arena.flush();
		view.scene.finishUploads();
		const colors = query().with(Tint).select(write(Tint));
		await world.execute([colors], (rows) => {
			for (const [count, tint] of rows) {
				for (let row = 0; row < count; row++) {
					tint.g[row] = 0.75;
				}
			}
		});
		expect(update()).toBeGreaterThan(1);
		expect(moving.targets[0]).toBeGreaterThan(0);
		expect(moving.streams[0].length).toBe(0);
		expect(moving.streams[1].length).toBe(0);
		expect(batch.attributes.data[7 * (batch.count - 1) + 5]).toBe(0.75);
		expect(arena.stage(batch, allocation)).toBe(allocation);
	});

	it('uses recent draw counts near the cutoff without rebuilding an idle scene', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.build();
		world.revisions.enable();
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(100_000, [Mesh, Position3, Tint], (mesh) => {
				mesh.asset = shape;
			});
		});

		const pages = new MeshPages(store, world.registry);
		const view = new CameraView(NIL_ID, new SceneBatches(pages), false);
		frustumPlanes(view.planes, identity());
		const plan = new InstanceExtraction();
		const update = extractionFrames(plan, pages, meshes.resolve(world), [view]);
		expect(update()).toBe(0);
		expect(view.batches[0].count).toBe(100_000);
		view.scene.finishUploads();
		expect(update()).toBe(0);
		expect(view.dirtyBatches).toHaveLength(0);

		const positions = query().with(Mesh, Position3).select(write(Position3));
		const show = (visible: number) => world.execute([positions], (batches) => {
			for (const [count, p] of batches) {
				for (let i = 0; i < count; i++) {
					p.x[i] = visible-- > 0 ? 0 : 4;
				}
			}
		});
		await show(90_000);
		expect(update()).toBeGreaterThan(1);
		expect(view.batches[0].count).toBe(90_000);

		// Different entry and exit thresholds avoid switching back and forth.
		await show(6_000);
		update();
		await show(1_000);
		expect(update()).toBeGreaterThan(1);
		expect(view.batches[0].count).toBe(1_000);
		await show(6_000);
		expect(update()).toBe(0);
		expect(plan.layers).toBeUndefined();
		await show(100_000);
		expect(update()).toBe(0);
		expect(view.batches[0].count).toBe(100_000);
		await show(99_999);
		expect(update()).toBeGreaterThan(1);
		expect(view.batches[0].count).toBe(99_999);
	});

	it('waits for sustained sparse writes and returns to compact packing when the camera or workload changes', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.build();
		world.revisions.enable();
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(180_000, [Mesh, Position3, Tint], (mesh) => {
				mesh.asset = shape;
			});
			commands.spawn(20_000, [Mesh, Position3, Tint, RenderLayers], (mesh, _, _tint, layer) => {
				mesh.asset = shape;
				layer.mask = 1;
			});
		});

		const pages = new MeshPages(store, world.registry);
		const rows = meshes.resolve(world);
		const view = new CameraView(NIL_ID, new SceneBatches(pages), false);
		frustumPlanes(view.planes, identity());
		const plan = new InstanceExtraction();
		const prepare = () => plan.prepare(pages, rows, [view], 8);
		pages.update(rows, false);
		prepare();
		expect(pages.dirtyCount).toBe(200_000);
		expect(plan.length).toBeGreaterThan(1);

		const movers = query().with(RenderLayers, Position3).select(write(Position3));
		await world.execute([movers], (batches) => {
			for (const [, p] of batches) {
				p.x[0] = 0.25;
			}
		});
		pages.update(rows, false);
		expect(pages.dirtyCount).toBe(20_000);

		// Replay the page statistics to isolate layout selection from dispatch.
		for (let i = 0; i < 12; i++) {
			prepare();
			expect(plan.layers).toBeDefined();
		}
		const changed = vi.spyOn(view, 'changed', 'get').mockReturnValueOnce(true);
		prepare();
		for (let i = 0; i < 23; i++) {
			prepare();
			expect(plan.layers).toBeDefined();
		}
		prepare();
		expect(plan.layers).toBeUndefined();
		expect(plan.length).toBe(0);
		pages.dirtyCount = 50_000;
		prepare();
		expect(plan.layers).toBeUndefined();
		changed.mockReturnValueOnce(true);
		prepare();
		expect(plan.length).toBeGreaterThan(1);
		pages.dirtyCount = 20_000;
		for (let i = 0; i < 24; i++) {
			prepare();
		}
		expect(plan.layers).toBeUndefined();
		pages.dirtyCount = pages.count;
		prepare();
		expect(plan.length).toBeGreaterThan(1);
	});

	it('keeps independent camera layers through worker dispatch, cached updates and layout switches', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const { shape } = assets.register({ shape: 'shape.mesh' });
		await assets.load(shape);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.registerComponent(SpatialStatic)
			.build();
		world.revisions.enable();
		const pages = new MeshPages(store, world.registry);
		const rows = meshes.resolve(world);
		const makeView = (x: number) => {
			const scene = new SceneBatches(pages);
			const camera = new CameraView(NIL_ID, scene, false);
			const matrix = identity();
			matrix[12] = -x;
			frustumPlanes(camera.planes, matrix);
			return camera;
		};
		const left = makeView(0);
		const right = makeView(6);
		const plan = new InstanceExtraction();
		const update = extractionFrames(plan, pages, rows, [left, right]);

		await world.execute([EntityCommands], (commands) => {
			commands.spawn(200_000, [SpatialStatic, Mesh, Position3], (mesh, p, row) => {
				mesh.asset = shape;
				p.x = row % 20_000 === 0 ? 0 : row % 40_000 === 1 ? 6 : 12;
			});
			commands.spawn(2, [Mesh, Position3, Scale3, Tint, RenderLayers], (mesh, p, scale, tint, layers, row) => {
				mesh.asset = shape;
				p.x = 0.25;
				scale.x = -1;
				scale.y = scale.z = 1;
				tint.r = 0.5;
				tint.a = 1;
				layers.mask = row === 0 ? 1 : 0;
			});
		});

		expect(update()).toBeGreaterThan(1);
		const batch = left.batches[0];
		expect(batch.count).toBe(11);
		expect(batch.mirroredCount).toBe(1);
		expect(batch.tintedCount).toBe(1);
		expect(batch.positions.data[30]).toBe(0.25);
		expect(batch.layout.stride).toBe(6);
		expect(Array.from(batch.attributes.data.slice(0, 6))).toEqual([1, 1, 1, 1, 1, 1]);
		expect(batch.attributes.data[63]).toBe(0.5);
		expect(right.batches[0].count).toBe(5);

		using arena = new InstanceArena({
			maxBufferSize: 1 << 20,
			create: (size) => new Float32Array(size / 4),
			write: () => {},
			destroy: () => {}
		});
		arena.stage(batch);
		arena.flush();
		left.scene.finishUploads();
		right.scene.finishUploads();
		expect(update()).toBe(0);
		expect(left.dirtyBatches).toHaveLength(0);
		expect(right.dirtyBatches).toHaveLength(0);

		const moving = query().with(Tint, Position3).select(Entity, write(Position3));
		await world.execute([moving], (batches) => {
			for (const [, , position] of batches) {
				position.x[0] = 0.75;
			}
		});
		expect(update()).toBe(0);
		const movingLayer = plan.layers![1];
		const target = movingLayer.targets[0];
		expect(target).toBeGreaterThan(0);
		expect(movingLayer.streams[target].buffer).toBe(batch.positions.data.buffer);
		expect(movingLayer.streams[target + 1].buffer).toBe(batch.attributes.data.buffer);
		expect(movingLayer.offsets[0]).toBe(10);
		expect(batch.attributes.data[63]).toBe(0.5);
		expect(batch.positions.start).toBe(30);
		expect(batch.positions.data[30]).toBe(0.75);
		expect(right.dirtyBatches).toHaveLength(0);

		await world.execute([moving, EntityCommands], (batches, commands) => {
			for (const [, ids, position] of batches) {
				position.x[0] = 6;
				commands.attach(ids[0], SpatialStatic);
				commands.destroy(ids[1]);
			}
		});
		expect(update()).toBeGreaterThan(1);
		expect(left.batches[0].count).toBe(10);
		expect(right.batches[0].count).toBe(6);
		expect(right.batches[0].mirroredCount).toBe(1);

		expect(update([right])).toBe(0);
		expect(plan.layers).toBeUndefined();
		expect(right.batches[0].count).toBe(6);
		expect(update([right, left])).toBeGreaterThan(1);
		expect(right.batches[0].count).toBe(6);
		expect(left.batches[0].count).toBe(10);

		// A structural commit can invalidate a page even when it keeps the same ID.
		plan.prepare(pages, rows, [left, right], 8);
		for (let i = 0; i < plan.length; i++) {
			plan.at(i)!.count(rows);
		}
		plan.prefix();
		const fixed = query().with(SpatialStatic, Mesh).without(Tint).select(Entity);
		await world.execute([fixed, EntityCommands], (batches, commands) => {
			for (const [, ids] of batches) {
				commands.destroy(ids[0]);
				break;
			}
		});
		expect(() => plan.at(0)!.pack(rows)).toThrow('Mesh page changed during instance packing');
	});

	it('keeps upload views, fixed slots and lazy model choices through sparse and dense frames', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const ids = assets.register({ shape: 'shape.mesh', other: 'other.mesh', low: 'low.mesh' });
		const lods = registerModelLods(assets, [
			{ model: 'other.mesh', levels: [{ model: 'low.mesh', distance: 0.75 }] }
		]);
		await Promise.all([assets.load(ids.shape), assets.load(ids.other), assets.load(ids.low)]);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.registerComponent(SpatialStatic)
			.build();
		world.revisions.enable();
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(32, [Mesh, Position3, SpatialStatic], (mesh, p, row) => {
				mesh.asset = ids.shape;
				p.x = -0.5 + row / 32;
			});
			commands.spawn(32, [Mesh, Position3, SpatialStatic, Tint], (mesh, p) => {
				mesh.asset = ids.shape;
				p.x = 9;
			});
			commands.spawn(200_000, [Mesh, Position3, Tint], (mesh, p) => {
				mesh.asset = ids.other;
				p.x = 9;
			});
			commands.spawn([Mesh, Position3, RenderLayers], (mesh, p, layers) => {
				mesh.asset = ids.other;
				p.x = 9;
				layers.mask = 1;
			});
			commands.spawn(3, [Mesh, Position3, Scale3], (mesh, p, scale, row) => {
				mesh.asset = ids.shape;
				p.x = row === 2 ? 9 : 0.25 + 0.25 * row;
				scale.x = row === 1 ? -1 : 1;
				scale.y = scale.z = 1;
			});
		});

		const pages = new MeshPages(store, world.registry, lods);
		const view = new CameraView(NIL_ID, new SceneBatches(pages), false);
		frustumPlanes(view.planes, identity());
		const plan = new InstanceExtraction();
		const update = extractionFrames(plan, pages, meshes.resolve(world), [view]);
		expect(update()).toBeGreaterThan(1);
		const batch = view.batches[0];
		const fixed = plan.layers![0];
		expect(fixed.ranges[Range.Model]).toBeGreaterThan(0);
		expect(fixed.ranges[Range.Size + Range.Model]).toBe(-1);
		expect(batch.count).toBe(34);
		using arena = new InstanceArena({
			maxBufferSize: 1 << 20,
			create: (size) => new Float32Array(size / 4),
			write: () => {},
			destroy: () => {}
		});
		const allocation = arena.stage(batch);
		arena.flush();
		const positions = batch.positions.data;
		const attributes = batch.attributes.data;
		const movers = query().with(Scale3, Mesh, Position3).select(write(Position3));
		const move = async (x: number) => world.execute([movers], (rows) => {
			for (const [, p] of rows) {
				p.x[0] = x;
			}
		});

		for (let tick = 0; tick < 23; tick++) {
			view.scene.finishUploads();
			await move(0.375);
			expect(update()).toBeGreaterThan(1);
			expect(batch.positions.start).toBe(32 * 3);
		}

		// An idle frame must retain the captured mapping until the next partial write.
		view.scene.finishUploads();
		expect(update()).toBe(0);
		expect(view.dirtyBatches).toHaveLength(0);
		await move(9);
		expect(update()).toBe(0);
		expect(plan.layers).toBeUndefined();
		expect(view.batches[0]).toBe(batch);
		expect(batch.count).toBe(33);
		expect(batch.positions.data[32 * 3]).toBe(0.5);
		expect(batch.mirroredCount).toBe(1);

		// Change an invisible row's asset, then reveal it using only a position write.
		const replace = query().with(Scale3, Mesh).select(write(Mesh));
		await world.execute([replace], (rows) => {
			for (const [, mesh] of rows) {
				mesh.asset[2] = ids.other;
			}
		});
		update();
		expect(view.batches).toHaveLength(1);
		await world.execute([movers], (rows) => {
			for (const [, p] of rows) {
				p.x[1] = -0.125;
				p.x[2] = 0.875;
			}
		});
		update();
		expect(batch.positions.data[32 * 3]).toBe(-0.125);
		expect(view.batches[1].model).toBe(store.get(ids.low));

		// A completely hidden page did not allocate slots during the handoff.
		const hidden = query().with(RenderLayers, Position3).select(write(Position3));
		await world.execute([hidden], (rows) => {
			for (const [, p] of rows) {
				p.x[0] = 0.125;
			}
		});
		expect(update()).toBe(0);
		expect(plan.layers).toBeUndefined();
		expect(view.batches[2].model).toBe(store.get(ids.other));

		// Force compact packing again. Workers must write into the original arena.
		const all = query().with(Position3).select(write(Position3));
		await world.execute([all], (rows) => {
			for (const [, p] of rows) {
				p.x[0] = 9;
			}
		});
		expect(update()).toBeGreaterThan(1);
		expect(view.batches[0]).toBe(batch);
		expect(batch.positions.data).toBe(positions);
		expect(batch.attributes.data).toBe(attributes);
		expect(batch.count).toBe(32);
		expect(arena.stage(batch, allocation)).toBe(allocation);
	});

	it('refreshes distance LODs and outgrown spatial padding as assets and scale change', async () => {
		using assets = new AssetManager('https://example.test/');
		const store = assets.addLoaders({ mesh: { load: async () => model() } });
		const ids = assets.register({ shape: 'shape.mesh', low: 'low.mesh' });
		const lods = registerModelLods(assets, [
			{ model: 'shape.mesh', levels: [{ model: 'low.mesh', distance: 5 }] }
		]);
		await assets.load(ids.shape);
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.addPlugin(Graphics)
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(PackedGrid3, gridOptions))
			.build();
		const pages = new MeshPages(store, world.registry, lods);
		const rows = meshes.resolve(world);
		const views = Array.from({ length: 4 }, (_, i) => {
			const view = new CameraView(NIL_ID, new SceneBatches(pages), false);
			frustumPlanes(view.planes, identity());
			view.view[ViewUniformOffset.Eye + 2] = i * 5;
			return view;
		});
		const index = world.resources.get(SpatialIndex3);
		const visibility = new FrustumQueryBatch3();
		const work = new InstanceExtraction();
		const update = () => {
			visibility.prepare(index, views);
			visibility.finish();
			pages.update(rows, false, undefined, visibility.result(0));
			work.prepare(pages, rows, views, 4, visibility);
			for (let i = 0; i < work.length; i++) {
				work.at(i)!.count(rows);
			}
			work.prefix();
			for (let i = 0; i < work.length; i++) {
				work.at(i)!.pack(rows);
			}
			expect(work.layers).toBeDefined();
			views.forEach((view, i) => view.finishScene(false, work.layers, i));
		};

		await world.execute([EntityCommands], (commands) => {
			commands.spawn(50_000, [Mesh, Position3, Scale3, Aabb3], (mesh, p, scale, box, row) => {
				mesh.asset = ids.shape;
				p.x = box.minX = box.maxX = row < 2 ? 1.125 : 6;
				scale.x = row === 1 ? 2 : 1;
				scale.y = scale.z = 1;
			});
			// This mesh is outside the spatial source and must still be tested.
			commands.spawn([Mesh, Position3], (mesh) => {
				mesh.asset = ids.shape;
			});
		});
		await world.tick();
		update();
		expect(views.map((view) => view.batches[0].count)).toEqual([1, 1, 1, 1]);
		expect(views[1].batches[0].model).toBe(store.get(ids.shape));

		await assets.load(ids.low);
		update();
		expect(views[0].batches[0].model).toBe(store.get(ids.shape));
		expect(views[1].batches[0].model).toBe(store.get(ids.low));

		const scales = query().with(Scale3).select(write(Scale3));
		await world.execute([scales], (batches) => {
			for (const [, scale] of batches) {
				scale.x[0] = 3;
				break;
			}
		});
		await world.tick();
		update();
		expect(views.map((view) => view.batches[0].count)).toEqual([2, 2, 2, 2]);
		assets.unload(ids.low);
		update();
		expect(views[1].batches[0].model).toBe(store.get(ids.shape));
		expect(views[1].batches[0].count).toBe(2);

		assets.unload(ids.shape);
		update();
		expect(views.every((view) => view.batches.length === 0)).toBe(true);
	});
});
