import { AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld, query, read, write } from '@dark-star/ecs';
import {
	ActiveCamera,
	CameraUp,
	FlyCamera3,
	FollowCamera3,
	Graphics,
	OrbitCamera3,
	OrthographicCamera3,
	PerspectiveCamera3
} from '@dark-star/graphics';
import { Position3, Rotation3, Transforms3 } from '@dark-star/transforms3';
import { describe, expect, it } from 'vitest';

import { CameraProjection3, Render, updateCameras } from '../src';

const cameraWorld = () =>
	createWorld().addPlugin(AssetsPlugin).addPlugin(Transforms3).addPlugin(Graphics);
const perspective = { fovY: Math.PI / 2, near: 1, far: 11 };
const origin = { x: 0, y: 0, z: 0 };
const identity = { ...origin, w: 1 };

describe('camera controllers', () => {
	it('writes both orbit transforms after controls and before consumers on the same tick', async () => {
		const controls = query()
			.with(OrbitCamera3)
			.select(write(OrbitCamera3))
			.system((rows) => {
				for (const [count, orbit] of rows) {
					for (let row = 0; row < count; row++) {
						orbit.distance[row] = 8;
					}
				}
			})
			.before(updateCameras);
		const renderer = Render();
		const seen: number[][] = [];
		const inspect = query()
			.with(OrbitCamera3, Position3, Rotation3, PerspectiveCamera3)
			.select(read(OrbitCamera3), read(Position3), read(Rotation3), read(PerspectiveCamera3))
			.system((rows) => {
				rows.each((orbit, position, rotation, lens) => {
					const view = new CameraProjection3().set(position, rotation, lens, 1.5);
					const target = view.project(orbit.targetX, orbit.targetY, orbit.targetZ)!;
					expect(target.x).toBeCloseTo(0);
					expect(target.y).toBeCloseTo(0);
					expect(target.depth).toBeCloseTo(8);
					seen.push([position.x, position.y, position.z]);
				});
			})
			.after(updateCameras)
			.before(renderer.prepare);

		expect(renderer.prepare.afterSystems.has(updateCameras)).toBe(true);
		expect(updateCameras.afterSystems.has(controls)).toBe(false);
		expect(updateCameras.beforeSystems.has(renderer.prepare)).toBe(false);
		expect(updateCameras.beforeSystems.has(inspect)).toBe(false);

		await using world = await cameraWorld()
			.registerSystem(inspect)
			.addPlugin(renderer)
			.registerSystem(controls)
			.build();

		for (const upAxis of [CameraUp.Y, CameraUp.Z]) {
			world.registry.createEntity(
				[ActiveCamera, OrbitCamera3, Position3, Rotation3, PerspectiveCamera3],
				(orbit, _position, _rotation, lens) => {
					Object.assign(orbit, {
						targetX: 1,
						targetY: 2,
						targetZ: 3,
						upAxis,
						yaw: Math.PI / 2,
						pitch: Math.PI / 6
					});
					Object.assign(lens, perspective);
				}
			);
		}

		await world.tick(0);
		expect(seen).toHaveLength(2);
		expect(seen[0][0]).toBeCloseTo(1 + Math.sqrt(48));
		expect(seen[0][1]).toBeCloseTo(6);
		expect(seen[0][2]).toBeCloseTo(3);
		expect(seen[1][0]).toBeCloseTo(1);
		expect(seen[1][1]).toBeCloseTo(2 + Math.sqrt(48));
		expect(seen[1][2]).toBeCloseTo(7);
	});

	it('tracks live targets and keeps the last pivot when a component or generation disappears', async () => {
		await using world = await cameraWorld().addPlugin(Render()).build();
		const { registry } = world;
		const target = registry.createEntity([Position3], (position) => {
			position.x = 2;
		});
		const camera = registry.createEntity(
			[ActiveCamera, OrbitCamera3, FollowCamera3, Position3, Rotation3, OrthographicCamera3],
			(orbit, follow, _position, _rotation, lens) => {
				orbit.distance = 6;
				Object.assign(follow, { target, offsetX: 1, offsetY: 2, offsetZ: -1 });
				Object.assign(lens, { height: 6, near: 0, far: 10 });
			}
		);

		await world.tick();
		expect(registry.getComponent(camera, Position3)).toMatchObject({ x: 3, y: 2, z: 5 });
		registry.detachComponent(target, Position3);
		await world.tick();
		expect(registry.getComponent(camera, Position3)!.x).toBe(3);
		registry.attachComponent(target, Position3, { x: 8 });
		await world.tick();
		expect(registry.getComponent(camera, Position3)!.x).toBe(9);
		registry.destroyEntity(target);
		registry.createEntity([Position3], (position) => {
			position.x = 100;
		});
		await world.tick();
		expect(registry.getComponent(camera, Position3)!.x).toBe(9);

		registry.getComponent(camera, FollowCamera3)!.target = camera;
		await world.tick();
		expect(registry.getComponent(camera, Position3)).toMatchObject({ x: 9, y: 2, z: 5 });
	});

	it('integrates local fly speeds once, even when yaw changes on a zero-duration tick', async () => {
		await using world = await cameraWorld().addPlugin(Render()).build();
		const { registry } = world;
		const camera = registry.createEntity(
			[ActiveCamera, FlyCamera3, Position3, Rotation3, PerspectiveCamera3],
			(fly, position, _rotation, lens) => {
				Object.assign(fly, { yaw: Math.PI / 2, forward: 4, right: 2, up: 1 });
				position.x = 10;
				Object.assign(lens, perspective);
			}
		);
		await world.tick(0);
		expect(registry.getComponent(camera, Rotation3)!.y).toBeCloseTo(Math.SQRT1_2);
		expect(registry.getComponent(camera, Position3)!.x).toBe(10);
		await world.tick(0.5);
		const pose = registry.getComponent(camera, Position3)!;
		expect(pose.x).toBeCloseTo(8);
		expect(pose.y).toBeCloseTo(0.5);
		expect(pose.z).toBeCloseTo(-1);
		registry.detachComponent(camera, ActiveCamera);
		await world.tick(1);
		expect(registry.getComponent(camera, Position3)!.x).toBeCloseTo(8);
	});

	it('flies uphill in a Z-up scene and projects the new forward direction through the center', async () => {
		await using world = await cameraWorld().addPlugin(Render()).build();
		const { registry } = world;
		const camera = registry.createEntity(
			[ActiveCamera, FlyCamera3, Position3, Rotation3, OrthographicCamera3],
			(fly, _p, _q, lens) => {
				Object.assign(fly, { upAxis: CameraUp.Z, pitch: Math.PI / 4, forward: 4 });
				Object.assign(lens, { height: 8, near: 0.1, far: 100 });
			}
		);
		await world.tick(0.5);
		const position = registry.getComponent(camera, Position3)!;
		expect(position.x).toBeCloseTo(-Math.SQRT2);
		expect(position.y).toBeCloseTo(0);
		expect(position.z).toBeCloseTo(Math.SQRT2);
		const view = new CameraProjection3().set(
			position,
			registry.getComponent(camera, Rotation3)!,
			registry.getComponent(camera, OrthographicCamera3)!,
			1
		);
		const ray = view.ray(0, 0);
		expect(ray.directionX).toBeCloseTo(-Math.SQRT1_2);
		expect(ray.directionZ).toBeCloseTo(Math.SQRT1_2);
	});

	it('preserves manual transforms and gives orbit priority over fly when both are attached', async () => {
		await using world = await cameraWorld().addPlugin(Render()).build();
		const { registry } = world;
		const manual = registry.createEntity(
			[ActiveCamera, Position3, Rotation3, PerspectiveCamera3],
			(p, q, lens) => {
				p.x = 3;
				q.w = 1;
				Object.assign(lens, perspective);
			}
		);
		const mixed = registry.createEntity(
			[ActiveCamera, Position3, Rotation3, PerspectiveCamera3, FlyCamera3, OrbitCamera3],
			(_p, _q, lens, fly, orbit) => {
				Object.assign(lens, perspective);
				fly.forward = 10;
				orbit.distance = 2;
			}
		);
		await world.tick(1);
		expect(registry.getComponent(manual, Position3)!.x).toBe(3);
		expect(registry.getComponent(mixed, Position3)!.z).toBe(2);
	});
});

describe('CameraProjection3', () => {
	it('casts a perspective ray between clip planes and projects a point on it back to the viewport', () => {
		const view = new CameraProjection3().set(origin, identity, perspective, 2);
		const ray = view.ray(0.5, -1);
		expect(ray).toMatchObject({ originX: 1, originY: -1, originZ: -1 });
		expect(ray.maxDistance).toBeCloseTo(10 * Math.sqrt(3));
		expect(Math.hypot(ray.directionX, ray.directionY, ray.directionZ)).toBeCloseTo(1);
		const distance = ray.maxDistance / 2;
		const point = view.project(
			ray.originX + ray.directionX * distance,
			ray.originY + ray.directionY * distance,
			ray.originZ + ray.directionZ * distance
		)!;
		expect(point.x).toBeCloseTo(0.5);
		expect(point.y).toBeCloseTo(-1);
		expect(point.depth).toBeCloseTo(6);
		expect(view.project(0, 0, 1)).toBeUndefined();
		expect(view.project(0, 0, -12)).toBeUndefined();
		expect(view.ray(0, 0)).toBe(ray);
	});

	it('offsets parallel orthographic rays and supports switching lenses on a translated camera', () => {
		const view = new CameraProjection3().set(origin, identity, perspective, 1);
		view.set({ x: 1, y: 2, z: 3 }, identity, { height: 4, near: -2, far: 8 }, 2);
		const ray = view.ray(1, -1);
		expect(ray).toMatchObject({
			originX: 5,
			originY: 0,
			originZ: 5,
			directionZ: -1,
			maxDistance: 10
		});
		expect(view.project(5, 0, 0)).toEqual({ x: 1, y: -1, depth: 3 });
		expect(view.ray(-1, 1)).toMatchObject({
			originX: -3,
			originY: 4,
			originZ: 5,
			directionZ: -1
		});
	});

	it('rejects uninitialized queries and invalid view dimensions or lenses', () => {
		const view = new CameraProjection3();
		expect(() => view.ray(0, 0)).toThrow();
		expect(() => view.project(0, 0, 0)).toThrow();
		expect(() => view.set(origin, identity, perspective, 0)).toThrow();
		expect(() => view.set(origin, identity, { ...perspective, near: 0 }, 1)).toThrow();
		expect(() => view.set(origin, identity, { height: 0, near: 0, far: 1 }, 1)).toThrow();
	});
});
