import { describe, expect, it } from 'vitest';

import { f32 } from '@dark-star/schema';
import { Registry, ReadonlyTable, component } from '@dark-star/entities';

import { query } from '../../src/query/query-builder';
import { MainCommandBuffer } from '../../src/commands/command-buffer';

describe('QueryCursor', () => {
	it('uses original page IDs and keeps direct page lookup within the cursor shard', () => {
		const registry = new Registry();
		const world = { registry, queries: registry.queries, commands: new MainCommandBuffer(registry) };
		const Position = component({ x: f32 });
		registry.registerComponent(Position);
		const first = registry.createEntity([Position]);
		const table = registry.getEntityTable(first)!;
		registry.createEntity(table.pageCapacity, [Position]);
		const cursor = query().with(Position).select(Position).resolve(world).createCursor();
		const shard = new ReadonlyTable(table.id, table.type, table.columnLayout, table.pageCapacity, table.pageBufferSize);
		shard.pages.push(table.pages[1]);
		cursor.setTables([shard]);

		expect(cursor.getPage(table.id, table.pages[0].id)).toBeUndefined();
		const batch = cursor.getPage(table.id, table.pages[1].id)!;
		expect(batch[0]).toBe(1);
		batch[1].x[0] = 9;
		expect(cursor.getPage(table.id, table.pages[1].id)).toBe(batch);

		shard.pages[0] = table.pages[0];
		cursor.setTables([shard]);
		expect(cursor.getPage(table.id, table.pages[1].id)).toBeUndefined();
		expect(cursor.getPage(table.id, table.pages[0].id)?.[0]).toBe(table.pageCapacity);
	});

	it('handles optional columns when rebinding full tables and page subsets', () => {
		const registry = new Registry();
		const world = { registry, queries: registry.queries, commands: new MainCommandBuffer(registry) };
		const Position = component({ x: f32 });
		const Velocity = component({ x: f32 });
		registry.registerComponent(Position);
		registry.registerComponent(Velocity);
		const moving = registry.createEntity([Position, Velocity]);
		registry.setComponent(moving, Velocity, { x: 3 });
		const still = registry.createEntity([Position]);
		const movingTable = registry.getEntityTable(moving)!;
		const stillTable = registry.getEntityTable(still)!;
		const cursor = query()
			.with(Position)
			.withAny(Position, Velocity)
			.select(Position, Velocity)
			.resolve(world)
			.createCursor();

		cursor.setTables([movingTable, stillTable]);
		const velocities: (number | undefined)[] = [];
		cursor.each((_position, velocity) => velocities.push(velocity?.x));
		expect(velocities).toEqual([3, undefined]);

		cursor.setTables([movingTable, stillTable], new Map([[stillTable.id, stillTable.pages]]));
		velocities.length = 0;
		cursor.each((_position, velocity) => velocities.push(velocity?.x));
		expect(velocities).toEqual([undefined]);
		expect([...cursor].map(([count, , velocity]) => [count, velocity])).toEqual([[1, undefined]]);
	});

	it('reuses a cursor across table subsets', () => {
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

		const selector = query().with(Position).select(Position);
		const result = selector.resolve(world);
		const cursor = result.createCursor();

		const tables = result.query.tables;
		const singleTable = tables.find((table) => table.type.length === 1);
		const multiTable = tables.find((table) => table.type.length === 2);

		expect(singleTable).toBeTruthy();
		expect(multiTable).toBeTruthy();

		const firstValues: number[] = [];
		cursor.setTables([singleTable!]);
		cursor.each((pos) => {
			firstValues.push(pos.x);
		});
		expect(firstValues).toEqual([1]);

		const secondValues: number[] = [];
		cursor.setTables([multiTable!]);
		cursor.each((pos) => {
			secondValues.push(pos.x);
		});
		expect(secondValues).toEqual([2]);

		const allValues: number[] = [];
		result.each((pos) => {
			allValues.push(pos.x);
		});
		expect(allValues.sort((a, b) => a - b)).toEqual([1, 2]);
	});

	it('tracks new tables added after query registration', () => {
		const registry = new Registry();
		const commands = new MainCommandBuffer(registry);
		const world = { registry, queries: registry.queries, commands };

		const Position = component({ x: f32 });
		const Health = component({ x: f32 });

		registry.registerComponent(Position);
		registry.registerComponent(Health);

		const entityA = registry.createEntity([Position]);
		registry.setComponent(entityA, Position, { x: 4 });

		const selector = query().with(Position).select(Position);
		const result = selector.resolve(world);
		const cursor = result.createCursor();

		const entityB = registry.createEntity([Position, Health]);
		registry.setComponent(entityB, Position, { x: 7 });
		registry.setComponent(entityB, Health, { x: 10 });

		const table = result.query.tables.find((entry) => entry.type.length === 2);
		expect(table).toBeTruthy();

		const values: number[] = [];
		cursor.setTables([table!]);
		cursor.each((pos) => {
			values.push(pos.x);
		});

		expect(values).toEqual([7]);
	});
});
