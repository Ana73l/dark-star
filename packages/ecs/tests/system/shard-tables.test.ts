import { describe, expect, it } from 'vitest';

import { f32 } from '@dark-star/schema';
import { Registry, component } from '@dark-star/entities';

import { buildShardTables } from '../../src/system/executors/parallel/shard-tables';

const createRegistryWithPages = () => {
	const registry = new Registry();
	const Position = component({ x: f32 });
	registry.registerComponent(Position);

	const seed = registry.createEntity([Position]);
	registry.setComponent(seed, Position, { x: 1 });

	const table = registry.getEntityTable(seed)!;
	const pageCapacity = table.pageCapacity;
	for (let i = 0; i < pageCapacity; i++) {
		const entity = registry.createEntity([Position]);
		registry.setComponent(entity, Position, { x: i + 2 });
	}

	return { registry, table, Position };
};

describe('buildShardTables', () => {
	it('reuses cached tables across epochs and clears pages', () => {
		const { table } = createRegistryWithPages();
		expect(table.pages.length).toBeGreaterThan(1);

		const cache = { shardTables: new Map(), shardEpoch: 0 };
		const shards = {
			tableIds: new Int32Array([table.id, table.id]),
			pageIds: new Int32Array([table.pages[0].id, table.pages[1].id]),
			rowStarts: new Int32Array([0, 0]),
			rowEnds: new Int32Array([1, 1])
		};

		const firstTarget: any[] = [];
		buildShardTables(cache, shards, 0, 1, (tableId) => (tableId === table.id ? table : undefined), firstTarget);
		expect(firstTarget.length).toBe(1);
		expect(firstTarget[0].pages.length).toBe(1);
		expect(firstTarget[0].pages[0].id).toBe(table.pages[0].id);

		const cachedTable = firstTarget[0];

		const secondTarget: any[] = [];
		buildShardTables(cache, shards, 1, 1, (tableId) => (tableId === table.id ? table : undefined), secondTarget);
		expect(secondTarget.length).toBe(1);
		expect(secondTarget[0]).toBe(cachedTable);
		expect(secondTarget[0].pages.length).toBe(1);
		expect(secondTarget[0].pages[0].id).toBe(table.pages[1].id);
	});

	it('skips missing tables or pages', () => {
		const { table } = createRegistryWithPages();

		const cache = { shardTables: new Map(), shardEpoch: 0 };
		const shards = {
			tableIds: new Int32Array([9999, table.id]),
			pageIds: new Int32Array([0, 9999]),
			rowStarts: new Int32Array([0, 0]),
			rowEnds: new Int32Array([1, 1])
		};

		const target: any[] = [];
		buildShardTables(cache, shards, 0, 2, (tableId) => (tableId === table.id ? table : undefined), target);
		expect(target.length).toBe(0);
	});
});
