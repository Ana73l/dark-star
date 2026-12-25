import { createWorld, EntityCommands, NIL_ID, query, write, type World } from '@dark-star/ecs';
import { Aabb3, Box3, Geometry3, Sphere3 } from '@dark-star/geometry3';
import {
	AmbientLight3,
	Environment3,
	EnvironmentVolume3,
	Fog3,
	FogMode,
	FogVolume3,
	Graphics,
	Hidden,
	Light3,
	PerspectiveCamera3,
	RenderLayers,
	Skybox3
} from '@dark-star/graphics';
import { Position3, Rotation3, Transforms3 } from '@dark-star/transforms3';
import { describe, expect, it } from 'vitest';

import {
	FOG_LAYER_FLOATS,
	FOG_VOLUME_FLOATS,
	MAX_FOG_LAYERS,
	MAX_FOG_VOLUMES,
	VIEW_FLOATS,
	ViewUniformOffset as Offset
} from '../src/graphics/frame';
import { frustumPlanes, identity, perspective, FRUSTUM_PLANE_FLOATS } from '../src/matrix';
import { environmentAccess, environments, SceneEnvironment } from '../src/scene/environment';
import { ViewSky } from '../src/scene/view-sky';

const makeView = () => ({
	sky: new ViewSky(identity(), identity()),
	entity: NIL_ID,
	planes: new Float32Array(FRUSTUM_PLANE_FLOATS),
	layers: 1,
	view: new Float32Array(VIEW_FLOATS),
	viewRevision: 0,
	environmentFloats: 0
});

const snapshot = (world: World) => {
	const scene = new SceneEnvironment();
	const rows = environments.resolve(world);
	const access = environmentAccess.resolve(world);
	return (view: ReturnType<typeof makeView>) => scene.update(view, rows, access);
};

describe('Camera environment', () => {
	it('blends only matching sky layers and stops at the first opaque region', async () => {
		await using world = await createWorld()
			.addPlugin(Graphics)
			.addPlugin(Transforms3)
			.addPlugin(Geometry3)
			.build();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Skybox3], (sky) => {
				sky.asset = 1;
				sky.intensity = 0.8;
			});
			commands.spawn(
				[Environment3, EnvironmentVolume3, Position3, Sphere3, RenderLayers, Skybox3],
				(region, volume, position, sphere, layers, sky) => {
					region.priority = 2;
					region.weight = 1;
					volume.blendDistance = 2;
					position.x = 2;
					sphere.radius = layers.mask = sky.intensity = 1;
					sky.asset = 2;
				}
			);
			// A deactivated camera retains its private background.
			commands.spawn([PerspectiveCamera3, Environment3, Skybox3], (_, region, sky) => {
				region.priority = 5;
				region.weight = sky.asset = 1;
			});
			commands.spawn([Environment3, Skybox3, Hidden], (region, sky) => {
				region.priority = 6;
				region.weight = sky.asset = 1;
			});
			commands.spawn([Environment3, Skybox3], (region, sky) => {
				region.priority = 7;
				region.weight = 1;
				sky.asset = 99;
			});
		});

		const images = [1, 2].map(() => ({ cube: false, images: [], released: false }));
		const scene = new SceneEnvironment({ revision: 1, get: (id) => images[id - 1] });
		const camera = makeView();
		const rows = environments.resolve(world);
		const access = environmentAccess.resolve(world);
		const update = () => scene.update(camera, rows, access);
		const { sky } = camera;

		update();
		expect(sky.count).toBe(2);
		expect(sky.blended).toBe(true);
		expect(sky.layers[0].image).toBe(images[1]);
		expect(sky.layers[0].data[7]).toBe(0.5);
		expect(sky.layers[1].image).toBe(images[0]);

		camera.view[Offset.Eye] = 2;
		update();
		expect(sky.count).toBe(1);
		expect(sky.blended).toBe(false);
		expect(sky.layers[0].image).toBe(images[1]);
		expect(sky.layers[1].image).toBeUndefined();

		camera.layers = 2;
		update();
		expect(sky.layers[0].image).toBe(images[0]);
		expect(sky.layers[0].data[3]).toBeCloseTo(0.8);
	});

	it('keeps sky rays independent of camera position and updates them on lens changes', () => {
		const camera = identity();
		const projection = identity();
		const sky = new ViewSky(camera, projection);
		const image = { cube: false, images: [], released: false };
		const update = () => {
			sky.reset();
			sky.add(image, 1, 1);
		};

		update();
		const layer = sky.layers[0];
		expect(layer.data[0]).toBe(0);
		expect(layer.data[5]).toBe(0);
		expect(layer.data[10]).toBe(-1);
		const revision = layer.revision;

		camera[12] = 100;
		update();
		expect(layer.revision).toBe(revision);
		perspective(projection, 2, Math.PI / 2, 0.1, 100);
		update();
		expect(layer.revision).toBe(revision + 1);
		expect(layer.data[0]).toBeCloseTo(2);
		expect(layer.data[5]).toBeCloseTo(1);
	});

	it('clears removed fog on a stationary camera and skips unchanged uploads', async () => {
		await using world = await createWorld().addPlugin(Graphics).build();

		const update = snapshot(world);
		const camera = makeView();
		update(camera);
		expect(camera.view[Offset.AmbientSky]).toBeCloseTo(0.08);
		expect(camera.environmentFloats).toBe(Offset.FogLayers);

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Environment3, Fog3], (region, fog) => {
				region.weight = 1;
				fog.mode = FogMode.Exponential;
				fog.density = 0.012;
			});
		});
		update(camera);
		const revision = camera.viewRevision;
		expect(camera.environmentFloats).toBe(Offset.FogLayers + FOG_LAYER_FLOATS);
		expect(camera.view[Offset.FogLayers + 6]).toBeCloseTo(0.012);
		update(camera);
		expect(camera.viewRevision).toBe(revision);

		const fogs = query().with(Fog3).select(write(Fog3));
		await world.execute([fogs], (rows) => {
			for (const [, fog] of rows) {
				fog.mode[0] = FogMode.Disabled;
			}
		});
		update(camera);
		expect(camera.viewRevision).toBe(revision + 1);
		expect(camera.environmentFloats).toBe(Offset.FogLayers);
		expect(camera.view[Offset.AmbientGround + 3]).toBe(0);
	});

	it('blends each effect independently across overlapping regions and camera layers', async () => {
		await using world = await createWorld()
			.addPlugin(Graphics)
			.addPlugin(Transforms3)
			.addPlugin(Geometry3)
			.build();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Environment3, Light3, AmbientLight3, Fog3], (region, light, fog) => {
				region.weight = 1;
				light.intensity = light.r = 1;
				fog.mode = FogMode.Linear;
				fog.end = 25;
			});
			commands.spawn([Environment3, Fog3, RenderLayers], (region, fog, layers) => {
				region.priority = 2;
				region.weight = 0.25;
				fog.mode = FogMode.Exponential;
				fog.density = 0.1;
				layers.mask = 1;
			});
			commands.spawn(
				[Environment3, EnvironmentVolume3, Position3, Sphere3, Light3, AmbientLight3],
				(region, volume, position, sphere, light) => {
					region.weight = 1;
					region.priority = 1;
					volume.blendDistance = 2;
					sphere.radius = 1;
					position.x = 2;
					light.b = light.intensity = 1;
				}
			);
			// A region waiting for its bounds must never behave like a global environment.
			commands.spawn([Environment3, EnvironmentVolume3, Fog3], (region) => {
				region.weight = 1;
				region.priority = 10;
			});
		});

		const update = snapshot(world);
		const first = makeView();
		const second = makeView();
		second.view[Offset.Eye] = 2;
		second.layers = 2;
		update(first);
		update(second);
		expect(first.view[Offset.AmbientSky]).toBe(0.5);
		expect(first.view[Offset.AmbientSky + 2]).toBe(0.5);
		expect(first.view[Offset.FogLayers + 3]).toBe(0.25);
		expect(first.view[Offset.FogLayers + FOG_LAYER_FLOATS + 3]).toBe(0.75);
		expect(second.view[Offset.AmbientSky + 2]).toBe(1);
		expect(second.view[Offset.FogLayers + 3]).toBe(1);
		expect(second.view[Offset.FogLayers + 4]).toBe(FogMode.Linear);
		update(first);
		expect(first.viewRevision).toBe(1);
	});

	it('retains the highest priority fog layers and nearest visible mist across overflow', async () => {
		await using world = await createWorld().addPlugin(Graphics).addPlugin(Geometry3).build();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn(MAX_FOG_LAYERS + 1, [Environment3, Fog3], (region, fog, row) => {
				region.priority = row;
				region.weight = 0.25;
				fog.mode = FogMode.Exponential;
				fog.density = row + 1;
			});
			commands.spawn(MAX_FOG_VOLUMES + 1, [Aabb3, FogVolume3], (box, mist, row) => {
				box.minX = (MAX_FOG_VOLUMES - row) / 32;
				box.maxX = box.minX + 0.1;
				box.maxY = box.maxZ = 1;
				mist.density = row + 1;
			});
			commands.spawn([Aabb3, FogVolume3], (box, mist) => {
				box.minX = 0.5;
				box.maxX = 0.25;
				mist.density = 100;
			});
		});

		const camera = makeView();
		frustumPlanes(camera.planes, identity());
		snapshot(world)(camera);
		expect(camera.view[Offset.AmbientGround + 3]).toBe(MAX_FOG_LAYERS);
		expect(camera.view[Offset.AmbientHorizon + 3]).toBe(MAX_FOG_VOLUMES);
		expect(camera.environmentFloats).toBe(Offset.ExtraDirections);
		for (let i = 0; i < MAX_FOG_LAYERS; i++) {
			expect(camera.view[Offset.FogLayers + i * FOG_LAYER_FLOATS + 6]).toBe(
				MAX_FOG_LAYERS + 1 - i
			);
		}
		for (let i = 0; i < MAX_FOG_VOLUMES; i++) {
			expect(camera.view[Offset.FogVolumes + i * FOG_VOLUME_FLOATS + 15]).toBe(
				MAX_FOG_VOLUMES + 1 - i
			);
		}
	});

	it('rotates a box for both frustum rejection and camera containment', async () => {
		await using world = await createWorld()
			.addPlugin(Graphics)
			.addPlugin(Geometry3)
			.addPlugin(Transforms3)
			.build();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn(
				[Environment3, EnvironmentVolume3, Position3, Rotation3, Box3, FogVolume3, Fog3],
				(region, _, p, q, box, mist, fog) => {
					region.weight = 1;
					p.x = 2;
					q.w = 1;
					box.halfWidth = box.halfHeight = 0.25;
					box.halfDepth = 3;
					mist.density = 0.4;
					fog.mode = FogMode.Linear;
					fog.end = 10;
				}
			);
		});

		const camera = makeView();
		frustumPlanes(camera.planes, identity());
		const update = snapshot(world);
		update(camera);
		expect(camera.environmentFloats).toBe(Offset.FogLayers);
		const boxes = query().with(Box3, Rotation3).select(write(Rotation3));
		await world.execute([boxes], (rows) => {
			for (const [, rotation] of rows) {
				rotation.y[0] = rotation.w[0] = Math.SQRT1_2;
			}
		});
		update(camera);
		expect(camera.view[Offset.AmbientGround + 3]).toBe(1);
		expect(camera.view[Offset.AmbientHorizon + 3]).toBe(1);
	});
});
