import { describe, expect, it } from 'vitest';
import { createWorld, Entity, query, read, write } from '@dark-star/ecs';
import { Aabb2, Geometry2 } from '@dark-star/geometry2';
import { Aabb3, Geometry3 } from '@dark-star/geometry3';

import {
	Spatial2,
	Spatial3,
	SpatialCategory,
	SpatialIndex2,
	SpatialIndex3,
	SpatialStatic,
	withSpatialPages
} from '../src';
import { RecordingStructure2, RecordingStructure3 } from './fixtures/recording-structure';

describe('Spatial sources', () => {
	it('projects live columns consistently in cached pages and ordinary batches', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(RecordingStructure3))
			.build();
		const { registry } = world;
		const id = registry.createEntity([Aabb3, SpatialCategory]);
		registry.setComponent(id, Aabb3, { minX: 3 });
		registry.setComponent(id, SpatialCategory, { mask: 8 });
		const source = query()
			.with(Aabb3, SpatialCategory)
			.select(Entity, read(Aabb3), read(SpatialCategory));
		const projected = withSpatialPages(source, (bounds) => ({
			left: bounds.minX,
			right: bounds.minX
		})).resolve(world);

		const [page] = projected.pages!;
		const [[count, ids, columns, categories]] = projected;
		expect(count).toBe(1);
		expect(ids[0]).toBe(id);
		expect(columns.left).toBe(columns.right);
		expect(columns.left[0]).toBe(3);
		expect(page.bounds.left[0]).toBe(3);
		expect(categories?.mask[0]).toBe(8);
		expect(page.category?.mask[0]).toBe(8);

		await world.tick();
		const revision = page.boundsRevision;
		registry.setComponent(id, Aabb3, { minX: 5 });
		await world.tick();
		expect(page.boundsRevision).toBeGreaterThan(revision);
		expect(projected.pages!.get(page.tableId, page.pageId)?.bounds).toBe(page.bounds);
		expect(page.bounds.left[0]).toBe(5);
	});

	it('retains cached page views and detects bounds, category, and membership changes', async () => {
		await using world = await createWorld().addPlugin(Geometry2).addPlugin(Spatial2(RecordingStructure2)).build();
		const { registry } = world;
		const first = registry.createEntity([Aabb2, SpatialCategory]);
		const second = registry.createEntity([Aabb2, SpatialCategory]);
		const stationary = registry.createEntity([Aabb2, SpatialStatic]);
		const index = world.resources.get(SpatialIndex2) as RecordingStructure2;
		expect(world.revisions.current).toBe(0);
		const moving = index.rows.moving.pages!;
		const fixed = index.rows.stationary.pages!;
		expect(world.revisions.current).toBeGreaterThan(0);
		const [page] = moving;
		const [staticPage] = fixed;
		const { tableId, pageId } = page;
		const initialLayout = moving.layoutRevision!;
		expect(page.count).toBe(2);
		expect(moving.get(tableId, pageId)).toBe(page);
		expect(fixed.get(tableId, pageId)).toBeUndefined();
		expect(staticPage.category).toBeUndefined();
		expect(staticPage.categoryRevision).toBeUndefined();

		await world.tick();
		const initial = [
			page.membershipRevision,
			page.boundsRevision,
			page.categoryRevision
		] as const;
		registry.setComponent(first, Aabb2, { minX: 2 });
		await world.tick();
		expect(page.membershipRevision).toBe(initial[0]);
		expect(page.boundsRevision).toBeGreaterThan(initial[1]);
		expect(page.categoryRevision).toBe(initial[2]);
		expect(page.bounds.minX[0]).toBe(2);
		expect(moving.layoutRevision).toBe(initialLayout);
		const boundsRevision = page.boundsRevision;
		registry.setComponent(first, SpatialCategory, { mask: 8 });
		await world.tick();
		expect(page.boundsRevision).toBe(boundsRevision);
		expect(page.categoryRevision).toBeGreaterThan(initial[2]!);
		expect(page.category?.mask[0]).toBe(8);
		expect(moving.layoutRevision).toBe(initialLayout);
		const membership = page.membershipRevision;
		registry.destroyEntity(second);
		const replacement = registry.createEntity([Aabb2, SpatialCategory]);
		await world.tick();
		expect(page.count).toBe(2);
		expect(page.membershipRevision).toBeGreaterThan(membership);
		expect(page.entities[1]).toBe(replacement);
		expect([...moving][0]).toBe(page);
		expect(moving.layoutRevision).toBeGreaterThan(initialLayout);

		registry.attachComponent(first, SpatialStatic);
		registry.destroyEntity(replacement);
		registry.destroyEntity(stationary);
		await world.tick();
		expect([...moving]).toHaveLength(0);
		expect(moving.layoutRevision).toBeGreaterThan(initialLayout);
		expect(moving.get(tableId, pageId)).toBeUndefined();
		expect(fixed.get(staticPage.tableId, staticPage.pageId)).toBeUndefined();
		const [newPage] = fixed;
		expect(newPage.entities[0]).toBe(first);
		expect(newPage.category?.mask[0]).toBe(8);
	});

	it('activates revisions during the first page-based preparation', async () => {
		class TrackingStructure extends RecordingStructure3 {
			public readonly observed: number[] = [];
			public override prepare() {
				const [page] = this.rows.moving.pages!;
				this.observed.push(page.boundsRevision);
				return super.prepare();
			}
		}
		const update = query()
			.with(Aabb3)
			.select(write(Aabb3))
			.system((rows) => {
				for (const [count, bounds] of rows) {
					for (let row = 0; row < count; row++) {
						bounds.minX[row]++;
					}
				}
			})
			.before(SpatialIndex3.prepare);
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(TrackingStructure))
			.registerSystem(update)
			.build();
		world.registry.createEntity([Aabb3]);
		const index = world.resources.get(SpatialIndex3) as TrackingStructure;
		expect(world.revisions.current).toBe(0);
		await world.tick();
		expect(index.observed).toEqual([0]);
		expect(world.revisions.current).toBeGreaterThan(0);
		await world.tick();
		expect(index.observed[1]).toBeGreaterThan(0);
		expect(index.entries[0].minX).toBe(2);
	});
});
