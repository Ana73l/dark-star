import { describe, expect, it } from 'vitest';
import { createWorld, query, write } from '@dark-star/ecs';

import { Spatial2, Spatial3, SpatialBounds2, SpatialBounds3, SpatialCategory, SpatialIndex2, SpatialIndex3, SpatialStatic } from '../src';
import { RecordingStructure2, RecordingStructure3 } from './fixtures/recording-structure';

describe('Spatial sources', () => {
	it('retains cached page views and detects bounds, category, and membership changes', async () => {
		await using world = await createWorld()
			.addPlugin(Spatial2(RecordingStructure2))
			.build();
		const { registry } = world;
		const first = registry.createEntity([SpatialBounds2, SpatialCategory]);
		const second = registry.createEntity([SpatialBounds2, SpatialCategory]);
		const stationary = registry.createEntity([SpatialBounds2, SpatialStatic]);
		const index = world.resources.get(SpatialIndex2) as RecordingStructure2;
		expect(world.revisions.current).toBe(0);
		const moving = index.rows.moving.pages!;
		const fixed = index.rows.stationary.pages!;
		expect(world.revisions.current).toBeGreaterThan(0);
		const [page] = moving;
		const [staticPage] = fixed;
		const { tableId, pageId } = page;
		expect(page.count).toBe(2);
		expect(moving.get(tableId, pageId)).toBe(page);
		expect(fixed.get(tableId, pageId)).toBeUndefined();
		expect(staticPage.category).toBeUndefined();
		expect(staticPage.categoryRevision).toBeUndefined();

		await world.tick();
		const initial = [page.membershipRevision, page.boundsRevision, page.categoryRevision] as const;
		registry.setComponent(first, SpatialBounds2, { minX: 2 });
		await world.tick();
		expect(page.membershipRevision).toBe(initial[0]);
		expect(page.boundsRevision).toBeGreaterThan(initial[1]);
		expect(page.categoryRevision).toBe(initial[2]);
		expect(page.bounds.minX[0]).toBe(2);
		const boundsRevision = page.boundsRevision;
		registry.setComponent(first, SpatialCategory, { mask: 8 });
		await world.tick();
		expect(page.boundsRevision).toBe(boundsRevision);
		expect(page.categoryRevision).toBeGreaterThan(initial[2]!);
		expect(page.category?.mask[0]).toBe(8);
		const membership = page.membershipRevision;
		registry.destroyEntity(second);
		const replacement = registry.createEntity([SpatialBounds2, SpatialCategory]);
		await world.tick();
		expect(page.count).toBe(2);
		expect(page.membershipRevision).toBeGreaterThan(membership);
		expect(page.entities[1]).toBe(replacement);

		registry.attachComponent(first, SpatialStatic);
		registry.destroyEntity(replacement);
		registry.destroyEntity(stationary);
		await world.tick();
		expect([...moving]).toHaveLength(0);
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
			.with(SpatialBounds3)
			.select(write(SpatialBounds3))
			.system((rows) => {
				for (const [count, bounds] of rows) {
					for (let row = 0; row < count; row++) {
						bounds.minX[row]++;
					}
				}
			})
			.before(SpatialIndex3.prepare);
		await using world = await createWorld()
			.addPlugin(Spatial3(TrackingStructure))
			.registerSystem(update)
			.build();
		world.registry.createEntity([SpatialBounds3]);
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
