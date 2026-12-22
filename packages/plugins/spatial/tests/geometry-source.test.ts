import { describe, expect, it } from 'vitest';

import { createWorld, NIL_ID, query, read, write } from '@dark-star/ecs';
import { Aabb2, Box2, Circle2, Geometry2, Point2 } from '@dark-star/geometry2';
import { Aabb3, Box3, Geometry3, Point3, Sphere3 } from '@dark-star/geometry3';
import { Position2, Rotation2, Scale2, Transforms2 } from '@dark-star/transforms2';
import { Position3, Rotation3, Scale3, Transforms3 } from '@dark-star/transforms3';

import {
	DefaultSpatialSource3, PackedGrid3, Spatial2, Spatial3, SpatialCategory, SpatialIndex2,
	SpatialIndex3, SpatialStatic
} from '../src';
import { RecordingStructure2 } from './fixtures/recording-structure';

const createGridWorld = () => createWorld()
	.addPlugin(Transforms3)
	.addPlugin(Geometry3)
	.addPlugin(Spatial3(PackedGrid3, {
		cellSize: 2,
		bounds: { minX: -16, minY: -16, minZ: -16, maxX: 16, maxY: 16, maxZ: 16 }
	}))
	.build();

describe('Spatial geometry', () => {
	it('indexes points only when positioned and promotes a point layer when boxes appear', async () => {
		await using world = await createGridWorld();
		const { registry } = world;
		const grid = world.resources.get(SpatialIndex3);
		const point = registry.createEntity([Point3]);
		registry.createEntity([Position3]);
		await world.tick();
		expect(grid.count).toBe(0);
		registry.attachComponent(point, Position3, { x: -3, y: 1, z: 2 });
		await world.tick();
		expect(grid.nearest(-3, 1, 2, 0)).toBe(point);

		const box = registry.createEntity([Position3, Box3]);
		registry.setComponent(box, Box3, { halfWidth: 3, halfHeight: 2, halfDepth: 1 });
		await world.tick();
		expect(grid.count).toBe(2);
		expect(grid.nearest(-3, 1, 2, 0)).toBe(point);
		expect(grid.nearest(3, -2, 1, 0)).toBe(box);
		expect(grid.nearest(3, -2, 1.1, 0)).toBe(NIL_ID);
		registry.detachComponent(point, Position3);
		await world.tick();
		expect(grid.count).toBe(1);
	});

	it('refreshes stationary boxes after rotation, scale, size, position and mask edits', async () => {
		await using world = await createGridWorld();
		const { registry } = world;
		const grid = world.resources.get(SpatialIndex3);
		const id = registry.createEntity([Box3, Position3, Scale3, Rotation3, SpatialStatic, SpatialCategory]);
		registry.setComponent(id, Box3, { halfWidth: 2, halfHeight: 1, halfDepth: 0.5 });
		registry.setComponent(id, Rotation3, { w: 1 });
		registry.setComponent(id, Scale3, { x: 1, y: 1, z: 1 });
		registry.setComponent(id, SpatialCategory, { mask: 1 });
		await world.tick();
		expect(grid.nearest(1.9, 0, 0, 0, 1)).toBe(id);
		const initial = grid.revision;
		await world.tick();
		expect(grid.revision).toBe(initial);

		registry.setComponent(id, Rotation3, { z: Math.SQRT1_2, w: Math.SQRT1_2 });
		await world.tick();
		expect(grid.nearest(1.9, 0, 0, 0)).toBe(NIL_ID);
		expect(grid.nearest(0, 1.9, 0, 0)).toBe(id);
		registry.setComponent(id, Scale3, { x: -2, y: 0, z: 3 });
		await world.tick();
		expect(grid.nearest(0, 3.9, 1.5, 0)).toBe(id);
		expect(grid.nearest(0.1, 0, 0, 0)).toBe(NIL_ID);
		registry.setComponent(id, Box3, { halfWidth: 0.5 });
		await world.tick();
		expect(grid.nearest(0, 3.9, 0, 0)).toBe(NIL_ID);
		registry.setComponent(id, Position3, { z: 20 });
		await world.tick();
		expect(grid.nearest(0, 0, 20, 0, 1)).toBe(id);
		registry.setComponent(id, SpatialCategory, { mask: 4 });
		await world.tick();
		expect(grid.nearest(0, 0, 20, 0, 1)).toBe(NIL_ID);
		expect(grid.nearest(0, 0, 20, 0, 4)).toBe(id);
	});

	it('matches the eight rotated corners at f32 boundaries with and without scale', async () => {
		await using world = await createGridWorld();
		const { registry } = world;
		const grid = world.resources.get(SpatialIndex3);
		const id = registry.createEntity([Position3, Box3, Rotation3]);
		const position = { x: -3.25, y: 1.75, z: 2 };
		const q = { x: 0.25, y: -0.5, z: 0.125, w: Math.fround(Math.sqrt(43) / 8) };
		registry.setComponent(id, Position3, position);
		registry.setComponent(id, Box3, { halfWidth: 2, halfHeight: 1, halfDepth: 0.5 });
		registry.setComponent(id, Rotation3, q);

		for (const scale of [undefined, { x: -1.5, y: 0, z: 0.75 }]) {
			if (scale) {
				registry.attachComponent(id, Scale3, scale);
			}
			await world.tick();

			// Use quaternion cross products on each corner, independent of the matrix projection.
			const corners = Array.from({ length: 8 }, (_, i) => {
				const x = (i & 1 ? 2 : -2) * (scale?.x ?? 1);
				const y = (i & 2 ? 1 : -1) * (scale?.y ?? 1);
				const z = (i & 4 ? 0.5 : -0.5) * (scale?.z ?? 1);
				const a = q.y * z - q.z * y + q.w * x;
				const b = q.z * x - q.x * z + q.w * y;
				const c = q.x * y - q.y * x + q.w * z;
				return {
					x: Math.fround(position.x + x + 2 * (q.y * c - q.z * b)),
					y: Math.fround(position.y + y + 2 * (q.z * a - q.x * c)),
					z: Math.fround(position.z + z + 2 * (q.x * b - q.y * a))
				};
			});
			const [[, , bounds]] = DefaultSpatialSource3[0].resolve(world);
			for (const [axis, min, max] of [
				['x', 'minX', 'maxX'], ['y', 'minY', 'maxY'], ['z', 'minZ', 'maxZ']
			] as const) {
				const coordinates = corners.map((point) => point[axis]);
				for (const [field, value, step] of [
					[min, Math.min(...coordinates), -1e-7], [max, Math.max(...coordinates), 1e-7]
				] as const) {
					expect(bounds[field][0]).toBe(value);
					const point = { ...position, [axis]: value };
					expect(grid.nearest(point.x, point.y, point.z, 0)).toBe(id);
					point[axis] += step;
					expect(grid.nearest(point.x, point.y, point.z, 0)).toBe(NIL_ID);
				}
			}
		}
	});

	it('rejects negative half-extents even when a zero scale would hide them', async () => {
		await using world = await createGridWorld();
		const id = world.registry.createEntity([Position3, Box3, Rotation3, Scale3]);
		world.registry.setComponent(id, Box3, { halfHeight: -1 });
		world.registry.setComponent(id, Rotation3, { w: 1 });
		await expect(world.tick()).rejects.toThrow(/nonnegative/);
	});

	it('uses the largest absolute scale for a sphere and gives explicit AABBs priority', async () => {
		await using world = await createGridWorld();
		const { registry } = world;
		const grid = world.resources.get(SpatialIndex3);
		const id = registry.createEntity([Sphere3, Position3, Scale3]);
		registry.setComponent(id, Sphere3, { radius: 2 });
		registry.setComponent(id, Scale3, { x: 1, y: 0, z: -3 });
		await world.tick();
		expect(grid.nearest(6, 0, 0, 0)).toBe(id);
		registry.setComponent(id, Sphere3, { radius: 1 });
		await world.tick();
		expect(grid.nearest(6, 0, 0, 0)).toBe(NIL_ID);
		registry.attachComponent(id, Aabb3, { minX: 10, maxX: 11 });
		await world.tick();
		expect(grid.count).toBe(1);
		expect(grid.nearest(0, 0, 0, 0)).toBe(NIL_ID);
		expect(grid.nearest(10, 0, 0, 0)).toBe(id);
		const revision = grid.revision;
		registry.setComponent(id, Position3, { x: -6 });
		await world.tick();
		expect(grid.revision).toBe(revision);
		registry.detachComponent(id, Aabb3);
		await world.tick();
		expect(grid.nearest(-6, 0, 0, 0)).toBe(id);
	});

	it('exposes the same 2D bounds to iterable and page-based structures', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry2)
			.addPlugin(Transforms2)
			.addPlugin(Spatial2(RecordingStructure2))
			.build();
		const { registry } = world;
		const index = world.resources.get(SpatialIndex2) as RecordingStructure2;
		const box = registry.createEntity([Box2, Position2, Rotation2, Scale2]);
		registry.setComponent(box, Box2, { halfWidth: 2, halfHeight: 1 });
		registry.setComponent(box, Position2, { x: 1, y: -3 });
		registry.setComponent(box, Rotation2, { radians: Math.PI / 2 });
		registry.setComponent(box, Scale2, { x: -3, y: 2 });
		const circle = registry.createEntity([Circle2, Position2, Scale2]);
		registry.setComponent(circle, Circle2, { radius: 3 });
		registry.setComponent(circle, Scale2, { x: -2, y: 1 });
		const point = registry.createEntity([Point2, Position2]);
		registry.setComponent(point, Position2, { y: 5 });
		const region = registry.createEntity([Aabb2]);
		registry.setComponent(region, Aabb2, { minX: -2, maxX: 8 });
		await world.tick();

		const pages = index.rows.moving.pages!;
		const expected = new Map([
			[box, [-1, -9, 3, 3]], [circle, [-6, -6, 6, 6]], [point, [0, 5, 0, 5]], [region, [-2, 0, 8, 0]]
		]);
		expect(index.count).toBe(4);
		for (const page of pages) {
			const bounds = page.bounds;
			const values = [bounds.minX[0], bounds.minY[0], bounds.maxX[0], bounds.maxY[0]];
			const coordinates = expected.get(page.entities[0])!;
			values.forEach((value, i) => expect(value).toBeCloseTo(coordinates[i]));
			expect(index.entries.find((entry) => entry.entity === page.entities[0])?.minX).toBe(values[0]);
		}
	});

	it('declares transform and shape reads for scheduling in both layers', () => {
		for (const source of DefaultSpatialSource3) {
			for (const component of [Position3, Rotation3, Scale3, Box3, Sphere3, Aabb3, SpatialCategory]) {
				expect(source.conflictsWith(query().with(component).select(write(component)))).toBe(true);
			}
			expect(source.conflictsWith(query().with(Position3).select(read(Position3)))).toBe(false);
		}
	});

	it('ignores empty intermediate tables left by adding explicit bounds', async () => {
		await using world = await createGridWorld();
		const id = world.registry.createEntity([Position3, Box3, Sphere3]);
		world.registry.attachComponent(id, Aabb3, { minX: 10, maxX: 11 });
		await world.tick();
		const grid = world.resources.get(SpatialIndex3);
		expect(grid.count).toBe(1);
		expect(grid.nearest(10, 0, 0, 0)).toBe(id);
	});

	it('rejects ambiguous local shapes and invalid dimensions', async () => {
		await using ambiguous = await createGridWorld();
		ambiguous.registry.createEntity([Position3, Box3, Sphere3]);
		await expect(ambiguous.tick()).rejects.toThrow(/one local shape/);

		await using invalid = await createGridWorld();
		const sphere = invalid.registry.createEntity([Position3, Sphere3]);
		invalid.registry.setComponent(sphere, Sphere3, { radius: -1 });
		await expect(invalid.tick()).rejects.toThrow(/nonnegative/);
	});
});
