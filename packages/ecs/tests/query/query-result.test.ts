import { describe, expect, it } from 'vitest';

import { f32, u16 } from '@dark-star/schema';
import { AoSComponent, Entity, Registry, component } from '@dark-star/entities';

import { AccessType, read, write } from '../../src/access';
import { query } from '../../src/query/query-builder';
import { QueryResult } from '../../src/query/query-result';
import { MainCommandBuffer } from '../../src/commands/command-buffer';

describe('QueryResult', () => {
	it('iterates via iterator batches', () => {
		const registry = new Registry();
		const commands = new MainCommandBuffer(registry);
		const world = { registry, queries: registry.queries, commands };

		const Position = component({ x: f32 });
		registry.registerComponent(Position);

		const entityA = registry.createEntity([Position]);
		registry.setComponent(entityA, Position, { x: 1 });

		const selector = query().with(Position).select(Position);
		const result = selector.resolve(world);

		const batches = Array.from(result);
		expect(batches.length).toBe(1);
		expect(batches[0][0]).toBe(1);
		const batch = batches[0][1] as { x?: Float32Array; } | Float32Array;
		if (batch instanceof Float32Array) {
			expect(batch[0]).toBe(1);
		} else {
			expect(batch.x?.[0]).toBe(1);
		}
	});

	it('respects pagesByTableId in shard results', () => {
		const registry = new Registry();
		const commands = new MainCommandBuffer(registry);
		const world = { registry, queries: registry.queries, commands };

		const Position = component({ x: f32 });
		registry.registerComponent(Position);

		const seed = registry.createEntity([Position]);
		registry.setComponent(seed, Position, { x: 1 });

		const table = registry.getEntityTable(seed)!;
		const capacity = table.pageCapacity;
		for (let i = 0; i < capacity; i++) {
			const entity = registry.createEntity([Position]);
			registry.setComponent(entity, Position, { x: i + 2 });
		}

		const selector = query().with(Position).select(Position);
		const result = selector.resolve(world);

		const pagesByTable = new Map<number, readonly any[]>();
		pagesByTable.set(table.id, [table.pages[0]]);
		const shard = result.createShard([table], pagesByTable);

		let count = 0;
		shard.each(() => {
			count++;
		});

		expect(count).toBe(table.pages[0].count);
		expect(shard.getPage(table.id, table.pages[0].id)?.[0]).toBe(table.pages[0].count);
		expect(shard.getPage(table.id, table.pages[1].id)).toBeUndefined();
	});

	it('retrieves live typed columns for matching pages and refreshes newly matched tables', () => {
		const registry = new Registry();
		const world = { registry, queries: registry.queries, commands: new MainCommandBuffer(registry) };
		const Position = component({ x: f32 });
		const Velocity = component({ x: f32 });
		registry.registerComponent(Position);
		registry.registerComponent(Velocity);
		const first = registry.createEntity([Position]);
		const unrelated = registry.createEntity([Velocity]);
		const firstTable = registry.getEntityTable(first)!;
		const unrelatedTable = registry.getEntityTable(unrelated)!;
		const result = query().with(Position).withAny(Position, Velocity)
			.select(Entity, write(Position), read(Velocity)).resolve(world);

		const batch = result.getPage(firstTable.id, firstTable.pages[0].id)!;
		expect(batch[0]).toBe(1);
		expect(batch[1][0]).toBe(first);
		expect(batch[3]).toBeUndefined();
		batch[2].x[0] = 12;
		expect(registry.getComponent(first, Position)?.x).toBe(12);
		expect(result.getPage(unrelatedTable.id, unrelatedTable.pages[0].id)).toBeUndefined();
		expect(result.getPage(firstTable.id, 1000)).toBeUndefined();

		const second = registry.createEntity([Position, Velocity]);
		registry.setComponent(second, Velocity, { x: 7 });
		const secondTable = registry.getEntityTable(second)!;
		const secondBatch = result.getPage(secondTable.id, secondTable.pages[0].id)!;
		expect(secondBatch).toBe(batch);
		expect(secondBatch[1][0]).toBe(second);
		expect(secondBatch[3]?.x[0]).toBe(7);
		registry.destroyEntity(second);
		expect(result.getPage(secondTable.id, secondTable.pages[0].id)).toBeUndefined();
	});

	it('yields undefined for optional components missing in a table', () => {
		const registry = new Registry();
		const commands = new MainCommandBuffer(registry);
		const world = { registry, queries: registry.queries, commands };

		const Position = component({ x: f32 });
		const Velocity = component({ x: f32 });
		registry.registerComponent(Position);
		registry.registerComponent(Velocity);

		const entityA = registry.createEntity([Position]);
		registry.setComponent(entityA, Position, { x: 1 });

		const entityB = registry.createEntity([Position, Velocity]);
		registry.setComponent(entityB, Position, { x: 2 });
		registry.setComponent(entityB, Velocity, { x: 3 });

		const selector = query().with(Position).withAny(Position, Velocity).select(Position, Velocity);
		const result = selector.resolve(world);

		const values: Array<[number, number | undefined]> = [];
		result.each((pos, vel) => {
			values.push([pos.x, vel ? vel.x : undefined]);
		});

		expect(values).toContainEqual([1, undefined]);
		expect(values).toContainEqual([2, 3]);
	});

	it('iterates mixed AoS and SoA columns with implicit entity IDs', () => {
		const registry = new Registry();
		const world = { registry, queries: registry.queries, commands: new MainCommandBuffer(registry) };
		const Position = new AoSComponent({ x: f32, lane: u16 });
		const Velocity = component({ x: f32 });
		registry.registerComponent(Position);
		registry.registerComponent(Velocity);
		const first = registry.createEntity([Position, Velocity]);
		const second = registry.createEntity([Position, Velocity]);
		registry.setComponent(first, Position, { x: 10, lane: 1 });
		registry.setComponent(second, Position, { x: 20, lane: 2 });
		registry.setComponent(first, Velocity, { x: 2 });
		registry.setComponent(second, Velocity, { x: 3 });

		const result = query().with(Position, Velocity)
			.select(Entity, write(Position), read(Velocity)).resolve(world);
		const ids: bigint[] = [];
		for (const [count, entities] of result) {
			ids.push(...entities.subarray(0, count));
		}
		expect(ids).toEqual([first, second]);

		const updated: [bigint, number][] = [];
		result.each((entity, position, velocity) => {
			position.x += velocity.x * position.lane;
			updated.push([entity.id, position.x]);
		});

		expect(updated).toEqual([[first, 12], [second, 26]]);
	});

	it('yields undefined batches for optional components in iterator', () => {
		const registry = new Registry();
		const commands = new MainCommandBuffer(registry);
		const world = { registry, queries: registry.queries, commands };

		const Position = component({ x: f32 });
		const Velocity = component({ x: f32 });
		registry.registerComponent(Position);
		registry.registerComponent(Velocity);

		const entityA = registry.createEntity([Position]);
		registry.setComponent(entityA, Position, { x: 1 });

		const entityB = registry.createEntity([Position, Velocity]);
		registry.setComponent(entityB, Position, { x: 2 });
		registry.setComponent(entityB, Velocity, { x: 3 });

		const selector = query().with(Position).withAny(Position, Velocity).select(Position, Velocity);
		const result = selector.resolve(world);
		const batches = Array.from(result);

		expect(batches.length).toBe(2);

		const velocityId = registry.getComponentId(Velocity);
		const tables = result.query.tables;
		const missingTable = tables.find((table) => registry.getComponentColumnIndex(velocityId, table.id) === -1);
		expect(missingTable).toBeTruthy();

		const shardPages = new Map<number, readonly any[]>();
		shardPages.set(missingTable!.id, [missingTable!.pages[0]]);
		const shard = result.createShard([missingTable!], shardPages);
		const shardBatches = Array.from(shard);
		expect(shardBatches.length).toBe(1);

		const missingBatch = shardBatches[0];
		expect(missingBatch[2]).toBeUndefined();
		expect(missingBatch[0]).toBe(1);
		const positionBatch = missingBatch[1] as { x?: Float32Array } | Float32Array;
		if (positionBatch instanceof Float32Array) {
			expect(positionBatch[0]).toBe(1);
		} else {
			expect(positionBatch.x?.[0]).toBe(1);
		}
	});

	it('supports layout defined by component ids', () => {
		const registry = new Registry();
		const commands = new MainCommandBuffer(registry);
		const world = { registry, queries: registry.queries, commands };

		const Position = component({ x: f32 });
		registry.registerComponent(Position);

		const entity = registry.createEntity([Position]);
		registry.setComponent(entity, Position, { x: 9 });

		const selector = query().with(Position).select(Position);
		const base = selector.resolve(world);
		const result = new QueryResult(
			registry,
			base.query,
			[registry.getComponentId(Position)],
			[AccessType.Write]
		);

		let value = 0;
		result.each((pos) => {
			value = pos.x;
		});
		expect(value).toBe(9);
	});

	it('yields undefined for multiple missing optional components in iterator', () => {
		const registry = new Registry();
		const commands = new MainCommandBuffer(registry);
		const world = { registry, queries: registry.queries, commands };

		const Position = component({ x: f32 });
		const Velocity = component({ x: f32 });
		const Health = component({ x: f32 });
		registry.registerComponent(Position);
		registry.registerComponent(Velocity);
		registry.registerComponent(Health);

		const entity = registry.createEntity([Position]);
		registry.setComponent(entity, Position, { x: 5 });

		const selector = query().with(Position).withAny(Position, Velocity, Health).select(Position, Velocity, Health);
		const result = selector.resolve(world);

		const missingTable = result.query.tables.find((table) => table.type.length === 1)!;
		const shardPages = new Map<number, readonly any[]>();
		shardPages.set(missingTable.id, [missingTable.pages[0]]);
		const shard = result.createShard([missingTable], shardPages);
		const batches = Array.from(shard);
		expect(batches.length).toBe(1);
		const batch = batches[0];
		expect(batch[2]).toBeUndefined();
		expect(batch[3]).toBeUndefined();
	});
});
