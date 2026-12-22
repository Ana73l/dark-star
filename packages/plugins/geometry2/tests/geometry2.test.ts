import { describe, expect, it } from 'vitest';

import { createWorld, Entity, EntityCommands, query, read } from '@dark-star/ecs';
import { Aabb2, Box2, Circle2, Geometry2, Point2 } from '@dark-star/geometry2';

describe('Geometry2', () => {
	it('filters points separately from zero-radius circles', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry2)
			.build();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn(2, [Circle2], (shape, row) => {
				shape.radius = row * 2.5;
			});
			commands.spawn([Point2]);
		});

		const points = query()
			.with(Point2)
			.select(Entity);
		const circles = query()
			.with(Circle2)
			.select(read(Circle2));

		await world.execute([points, circles], (pointRows, shapeRows) => {
			const [[pointCount, ids]] = pointRows;
			const [[count, shapes]] = shapeRows;
			expect(pointCount).toBe(1);
			expect(world.registry.hasComponent(ids[0], Point2)).toBe(true);
			expect(world.registry.hasComponent(ids[0], Circle2)).toBe(false);
			expect(count).toBe(2);
			expect(shapes.radius).toBeInstanceOf(Float32Array);
			expect([shapes.radius[0], shapes.radius[1]]).toEqual([0, 2.5]);
		});
	});

	it('preserves local half-extents and signed world bounds with a zero-width axis', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry2)
			.build();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Box2], (box) => {
				box.halfWidth = 3;
				box.halfHeight = 2;
			});
			commands.spawn([Aabb2], (bounds) => {
				bounds.minX = -4;
				bounds.minY = -2;
				bounds.maxX = -4;
				bounds.maxY = 5;
			});
		});

		const boxes = query()
			.with(Box2)
			.select(read(Box2));
		const regions = query()
			.with(Aabb2)
			.select(read(Aabb2));

		await world.execute([boxes, regions], (boxRows, regionRows) => {
			const [[, box]] = boxRows;
			const [[, bounds]] = regionRows;
			expect([box.halfWidth[0], box.halfHeight[0]]).toEqual([3, 2]);
			expect([bounds.minX[0], bounds.maxX[0]]).toEqual([-4, -4]);
			expect([bounds.minY[0], bounds.maxY[0]]).toEqual([-2, 5]);
		});
	});
});
