import { createWorld, EntityCommands, query, write, type World } from '@dark-star/ecs';
import {
	DirectionalLight3, Graphics, Light3, LightShadow3, PointLight3, RenderLayers, SpotLight3
} from '@dark-star/graphics';
import { Position3, Rotation3, Transforms3 } from '@dark-star/transforms3';
import { describe, expect, it } from 'vitest';

import {
	LOCAL_LIGHT_FLOATS,
	MAX_DIRECTIONAL_LIGHTS,
	MAX_LOCAL_LIGHTS,
	VIEW_FLOATS,
	ViewUniformOffset as Offset
} from '../src/graphics/frame';
import { frustumPlanes, FRUSTUM_PLANE_FLOATS, identity } from '../src/matrix';
import { directionalLights, localLights, SceneLights } from '../src/scene/lights';

const createView = (layers = 1) => {
	const planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
	frustumPlanes(planes, identity());
	return { layers, planes, view: new Float32Array(VIEW_FLOATS), viewRevision: 0, lightFloats: 0 };
};

const snapshot = (world: World) => {
	const lights = new SceneLights();
	const directions = directionalLights.resolve(world);
	const local = localLights.resolve(world);
	return (camera: ReturnType<typeof createView>) => {
		lights.update(camera, directions, local);
		return lights;
	};
};

const createScene = () => createWorld().addPlugin(Transforms3).addPlugin(Graphics).build();

describe('Direct lighting', () => {
	it('combines directional lights, selects a shadow source per camera and skips unchanged uploads', async () => {
		await using world = await createScene();
		await world.execute([EntityCommands], (commands) => {
			commands.spawn([DirectionalLight3, Rotation3, Light3], (q, light) => {
				q.w = light.intensity = light.r = 1;
			});
			commands.spawn(
				[DirectionalLight3, Rotation3, Light3, LightShadow3, RenderLayers],
				(q, light, shadow, layers) => {
					q.x = q.w = 1;
					light.g = 0.5;
					light.intensity = 4;
					shadow.mapSize = 512;
					layers.mask = 1;
				}
			);
		});
		const update = snapshot(world);
		const main = createView();
		const other = createView(2);
		const lights = update(main);
		expect(lights.casts).toBe(true);
		expect(lights.sun.size).toBe(512);
		expect(main.view.slice(Offset.LightDirection, Offset.Ray)).toEqual(
			Float32Array.of(0, -1, 0, 2, 0, 2, 0, 0)
		);
		expect(main.view[Offset.ExtraDirections + 4]).toBe(1);
		const revision = main.viewRevision;
		expect(update(other).casts).toBe(false);
		expect(other.view[Offset.LightDirection + 3]).toBe(1);
		expect(other.view[Offset.LightRadiance]).toBe(1);
		expect(other.lightFloats).toBe(0);
		update(main);
		expect(main.viewRevision).toBe(revision);

		const all = query().with(DirectionalLight3, Light3).select(write(Light3));
		await world.execute([all], (rows) => {
			for (const [count, color] of rows) {
				for (let row = 0; row < count; row++) {
					color.intensity[row] = 0;
				}
			}
		});
		expect(update(main).casts).toBe(false);
		expect(main.view[Offset.LightDirection + 3]).toBe(0);
		expect(main.lightFloats).toBe(0);
		expect(main.viewRevision).toBeGreaterThan(revision);
	});

	it('keeps off-screen lamps within reach, culls by layers and excludes incomplete or disabled lights', async () => {
		await using world = await createScene();
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(4, [Light3, Position3, PointLight3], (light, p, point, row) => {
				light.r = 1;
				light.intensity = row === 0 ? 0 : 1;
				p.x = row === 1 ? 1.5 : row === 2 ? 3 : 0;
				point.range = row === 3 ? 0 : 1;
			});
			commands.spawn([Light3, Position3, SpotLight3], (light, _, spot) => {
				light.g = light.intensity = spot.range = 1;
			});
			commands.spawn(
				[Light3, Position3, SpotLight3, Rotation3, RenderLayers],
				(light, _, spot, q, layers) => {
					light.b = light.intensity = q.w = 1;
					spot.range = 2;
					spot.innerCone = spot.outerCone = Math.PI / 4;
					layers.mask = 2;
				}
			);
		});
		const update = snapshot(world);
		const camera = createView();
		update(camera);
		expect(camera.view[Offset.LightRadiance + 3]).toBe(1);
		expect(camera.view[Offset.LocalLights]).toBe(1.5);
		expect(camera.view[Offset.LocalLights + 7]).toBeLessThan(-1);
		camera.layers = 2;
		update(camera);
		expect(camera.view[Offset.LightRadiance + 3]).toBe(2);
		const spot = Offset.LocalLights + LOCAL_LIGHT_FLOATS;
		expect(camera.view[spot + 3]).toBe(0.25);
		expect(camera.view[spot + 7]).toBeCloseTo(Math.SQRT1_2);
		expect(camera.view[spot + 11]).toBe(camera.view[spot + 7]);
		expect(camera.view[spot + 10]).toBe(1);
		camera.planes[3] = -20;
		update(camera);
		expect(camera.view[Offset.LightRadiance + 3]).toBe(0);
		expect(camera.lightFloats).toBe(0);
	});

	it('keeps a shadowed sun and the nearest lamps when the uniform block fills', async () => {
		await using world = await createScene();
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(MAX_DIRECTIONAL_LIGHTS + 2, [DirectionalLight3, Light3, Rotation3], (light, q) => {
				light.r = light.intensity = q.w = 1;
			});
			commands.spawn([DirectionalLight3, Light3, Rotation3, LightShadow3], (light, q) => {
				light.b = light.intensity = q.w = 1;
			});
			commands.spawn(MAX_LOCAL_LIGHTS + 3, [PointLight3, Position3, Light3], (point, p, light, row) => {
				light.r = light.intensity = 1;
				point.range = MAX_LOCAL_LIGHTS + 4;
				p.x = MAX_LOCAL_LIGHTS + 2 - row;
			});
		});
		const camera = createView();
		const lights = snapshot(world)(camera);
		expect(lights.casts).toBe(true);
		expect(camera.view[Offset.LightRadiance + 2]).toBe(1);
		expect(camera.view[Offset.LightDirection + 3]).toBe(MAX_DIRECTIONAL_LIGHTS);
		expect(camera.view[Offset.LightRadiance + 3]).toBe(MAX_LOCAL_LIGHTS);
		expect(camera.lightFloats).toBe(VIEW_FLOATS);
		const origins = new Set<number>();
		for (let i = Offset.LocalLights; i < VIEW_FLOATS; i += LOCAL_LIGHT_FLOATS) {
			origins.add(camera.view[i]);
		}
		expect(origins.size).toBe(MAX_LOCAL_LIGHTS);
		expect(Math.max(...origins)).toBe(MAX_LOCAL_LIGHTS - 1);
	});
});
