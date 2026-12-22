import { describe, expect, it } from 'vitest';

import { createWorld, Entity, EntityCommands, query, read } from '@dark-star/ecs';
import { Aabb3, Box3, Geometry3, Point3, Sphere3 } from '@dark-star/geometry3';

describe('Geometry3', () => {
	it('filters points separately from zero-radius spheres', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.build();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn(2, [Sphere3], (shape, row) => {
				shape.radius = row * 2.5;
			});
			commands.spawn([Point3]);
		});

		const points = query()
			.with(Point3)
			.select(Entity);
		const spheres = query()
			.with(Sphere3)
			.select(read(Sphere3));

		await world.execute([points, spheres], (pointRows, shapeRows) => {
			const [[pointCount, ids]] = pointRows;
			const [[count, shapes]] = shapeRows;
			expect(pointCount).toBe(1);
			expect(world.registry.hasComponent(ids[0], Point3)).toBe(true);
			expect(world.registry.hasComponent(ids[0], Sphere3)).toBe(false);
			expect(count).toBe(2);
			expect(shapes.radius).toBeInstanceOf(Float32Array);
			expect([shapes.radius[0], shapes.radius[1]]).toEqual([0, 2.5]);
		});
	});

	it('preserves local half-extents and signed world bounds with a zero-width axis', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.build();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Box3], (box) => {
				box.halfWidth = 3;
				box.halfHeight = 2;
				box.halfDepth = 1;
			});
			commands.spawn([Aabb3], (bounds) => {
				bounds.minX = -4;
				bounds.minY = -2;
				bounds.minZ = -1;
				bounds.maxX = -4;
				bounds.maxY = 5;
				bounds.maxZ = 7;
			});
		});

		const boxes = query()
			.with(Box3)
			.select(read(Box3));
		const regions = query()
			.with(Aabb3)
			.select(read(Aabb3));

		await world.execute([boxes, regions], (boxRows, regionRows) => {
			const [[, box]] = boxRows;
			const [[, bounds]] = regionRows;
			expect([box.halfWidth[0], box.halfHeight[0], box.halfDepth[0]]).toEqual([3, 2, 1]);
			expect([bounds.minX[0], bounds.maxX[0]]).toEqual([-4, -4]);
			expect([bounds.minY[0], bounds.maxY[0]]).toEqual([-2, 5]);
			expect([bounds.minZ[0], bounds.maxZ[0]]).toEqual([-1, 7]);
		});
	});
});
