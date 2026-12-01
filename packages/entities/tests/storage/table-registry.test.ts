import { describe, expect, it, vi } from 'vitest';

import { Observable } from '@dark-star/misc';
import { uint32 } from '@dark-star/schema';

import {
	ANY_ID,
	ComponentRegistry,
	NIL_ID,
	Registry,
	TABLE_PAGE_LIMIT,
	TableRegistry,
	WILDCARD_ID,
	component,
	createId,
	createPair
} from '@dark-star/entities';

describe('TableRegistry', () => {
	it('locates entities beyond the old page limit and rejects overflow before publishing a page', () => {
		using registry = new Registry();
		const Position = component({ x: uint32 });
		registry.registerComponent(Position);
		const first = registry.createEntity([Position], (position) => {
			position.x = 1;
		});
		const table = registry.getEntityTable(first)!;
		table.freePageIds.length = 0;
		table.pages.length = 65_536;

		const wide = registry.createEntity([Position], (position) => {
			position.x = 2;
		});
		expect(table.pages[65_536].id).toBe(65_536);
		expect(registry.getComponent(first, Position)?.x).toBe(1);
		expect(registry.getComponent(wide, Position)?.x).toBe(2);

		table.freePageIds.length = 0;
		table.pages.length = TABLE_PAGE_LIMIT - 1;
		const last = registry.createEntity([Position], (position) => {
			position.x = 3;
		});
		expect(table.pages[TABLE_PAGE_LIMIT - 1].id).toBe(TABLE_PAGE_LIMIT - 1);
		expect(registry.getComponent(last, Position)?.x).toBe(3);

		table.freePageIds.length = 0;
		expect(() => registry.createEntity([Position])).toThrow('Archetype table page limit exceeded');
		expect(table.pages.length).toBe(TABLE_PAGE_LIMIT);
	});

	const createRegistry = () => {
		const components = new ComponentRegistry();
		const onTableCreated = new Observable<any>();
		const onTablePageCreated = new Observable<any>();
		const registry = new TableRegistry(components, {
			onTableCreated,
			onTablePageCreated,
			useSharedBuffer: false
		});
		return { components, onTableCreated, onTablePageCreated, registry };
	};

	it('creates and caches tables by component sets', () => {
		const { components, registry } = createRegistry();
		const Position = component({ x: uint32 });
		const Velocity = component({ x: uint32 });
		const posId = createId(1, 0);
		const velId = createId(2, 0);
		components.register(Position, posId);
		components.register(Velocity, velId);

		const tableA = registry.getOrCreateTable(new BigUint64Array([posId, velId]));
		const tableB = registry.getOrCreateTable(new BigUint64Array([velId, posId, velId]));
		expect(tableA).toBe(tableB);
	});

	it('keeps distinct archetypes and lookups correct inside a fingerprint collision bucket', async () => {
		const misc = await import('@dark-star/misc');
		const seed = vi.spyOn(misc, 'seedForId').mockReturnValue(1n);
		const { components, registry } = createRegistry();
		using tables = registry;
		try {
			const [position, velocity, health] = [1, 2, 3].map((index) => {
				const id = createId(index, 0);
				components.register(component({ value: uint32 }), id);
				return id;
			});
			const movement = tables.getOrCreateTable([position, velocity]);
			const actors = tables.getOrCreateTable([position, health]);
			const movingActors = tables.getOrCreateTable([velocity, health]);

			expect(new Set([movement.id, actors.id, movingActors.id]).size).toBe(3);
			expect([...movement.type]).toEqual([position, velocity]);
			expect([...actors.type]).toEqual([position, health]);
			expect([...movingActors.type]).toEqual([velocity, health]);
			expect(tables.getOrCreateTable([velocity, position])).toBe(movement);
			expect(tables.getOrCreateTable([health, position])).toBe(actors);
			expect(tables.getOrCreateTable([health, velocity])).toBe(movingActors);
			expect(tables.tableWithout(tables.tableWith(actors, velocity), velocity)).toBe(actors);
		} finally {
			seed.mockRestore();
		}
	});

	it('normalizes shapes containing the built-in Entity ID regardless of its position', () => {
		const { components, registry } = createRegistry();
		using tables = registry;
		const position = createId(1, 0);
		const health = createId(2, 0);
		const entity = createId(3, 0);
		components.register(component({ value: uint32 }), position);
		components.register(component({ value: uint32 }), health);
		tables.setEntityComponentId(entity);

		const table = tables.getOrCreateTable([position, entity, health, entity]);
		expect([...table.type]).toEqual([position, health]);
		expect(tables.getOrCreateTable([entity, health, position])).toBe(table);
		expect(tables.getComponentColumnIndex(entity, table.id)).toBe(0);
		expect(tables.getComponentColumnIndex(position, table.id)).toBe(1);
		expect(tables.getComponentColumnIndex(health, table.id)).toBe(2);
	});

	it('ignores NIL_ID entries when creating tables', () => {
		const { components, registry } = createRegistry();
		const Position = component({ x: uint32 });
		const posId = createId(1, 0);
		components.register(Position, posId);

		const table = registry.getOrCreateTable(new BigUint64Array([NIL_ID, posId]));
		expect(table.type.includes(NIL_ID)).toBe(false);
		expect(table.type.includes(posId)).toBe(true);
	});

	it('adds and removes components via edges', () => {
		const { components, registry } = createRegistry();
		const Position = component({ x: uint32 });
		const Velocity = component({ x: uint32 });
		const posId = createId(1, 0);
		const velId = createId(2, 0);
		components.register(Position, posId);
		components.register(Velocity, velId);

		const base = registry.getOrCreateTable(new BigUint64Array([posId]));
		const added = registry.tableWith(base, velId);
		expect(added.type.includes(velId)).toBe(true);

		const removed = registry.tableWithout(added, velId);
		expect(removed.type.includes(velId)).toBe(false);
	});

	it('provides move plans between tables', () => {
		const { components, registry } = createRegistry();
		const A = component({ x: uint32 });
		const B = component({ x: uint32 });
		const aId = createId(1, 0);
		const bId = createId(2, 0);
		components.register(A, aId);
		components.register(B, bId);

		const source = registry.getOrCreateTable(new BigUint64Array([aId]));
		const destination = registry.getOrCreateTable(new BigUint64Array([aId, bId]));
		const plan = registry.getMovePlan(source, destination);
		expect(plan.length).toBe(destination.columnLayout.length);
		expect(plan[0]).toBe(1);
		expect(plan[1]).toBe(-1);

		const cached = registry.getMovePlan(source, destination);
		expect(cached).toBe(plan);
	});

	it('tracks component column indices', () => {
		const { components, registry } = createRegistry();
		const Position = component({ x: uint32 });
		const posId = createId(1, 0);
		components.register(Position, posId);
		const tableMap = registry.ensureComponentEntry(posId);
		expect(tableMap).toBeDefined();
		const table = registry.getOrCreateTable(new BigUint64Array([posId]));

		expect(registry.getComponentColumnIndex(posId, table.id)).toBe(1);
		expect(registry.getComponentColumnIndex(createId(5, 0), table.id)).toBe(-1);
		expect(registry.hasComponentInTable(posId, table.id, table)).toBe(true);
		expect(registry.hasComponentInTable(createId(9, 0), table.id, table)).toBe(false);

		const tablesForComponent = registry.getTablesForComponent(posId);
		expect(tablesForComponent?.has(table.id)).toBe(true);
	});

	it('sets entity component id for existing tables', () => {
		const { components, registry } = createRegistry();
		const Position = component({ x: uint32 });
		const posId = createId(1, 0);
		const entityId = createId(999, 0);
		components.register(Position, posId);
		const table = registry.getOrCreateTable(new BigUint64Array([posId]));

		registry.setEntityComponentId(entityId);
		expect(registry.getComponentColumnIndex(entityId, table.id)).toBe(0);

		const same = registry.tableWith(table, entityId);
		expect(same).toBe(table);
	});

	it('manages table pages and free list', () => {
		const { components, registry } = createRegistry();
		const Position = component({ x: uint32 });
		const posId = createId(1, 0);
		components.register(Position, posId);
		const table = registry.getOrCreateTable(new BigUint64Array([posId]));

		const page = registry.findOrCreateAvailablePage(table);
		expect(page.inFreeList).toBe(true);
		const reused = registry.findOrCreateAvailablePage(table);
		expect(reused.id).toBe(page.id);
		page.count = page.capacity;
		registry.markPageUsed(table, page);
		expect(table.freePageIds.length).toBe(0);

		page.count = page.capacity - 1;
		registry.markPageAvailable(table, page);
		expect(table.freePageIds.length).toBe(1);
	});

	it('skips stale free list entries', () => {
		const { components, registry } = createRegistry();
		const Position = component({ x: uint32 });
		const posId = createId(1, 0);
		components.register(Position, posId);
		const table = registry.getOrCreateTable(new BigUint64Array([posId]));

		const page = registry.findOrCreateAvailablePage(table);
		page.count = page.capacity;
		page.inFreeList = true;
		table.freePageIds.push(page.id);

		const nextPage = registry.findOrCreateAvailablePage(table);
		expect(nextPage.id).not.toBe(page.id);

		const stale = registry.findOrCreateAvailablePage(table);
		stale.inFreeList = false;
		table.freePageIds.push(stale.id);
		const after = registry.findOrCreateAvailablePage(table);
		expect(after.id).not.toBe(stale.id);
	});

	it('getTableByTypeHash returns existing table', () => {
		const { components, registry } = createRegistry();
		const Position = component({ x: uint32 });
		const posId = createId(1, 0);
		components.register(Position, posId);
		const table = registry.getOrCreateTable(new BigUint64Array([posId]));
		const byHash = registry.getTableByTypeHash(table.typeHash);
		expect(byHash).toBe(table);
	});

	it('notifies on table and page creation', () => {
		const { components, onTableCreated, onTablePageCreated, registry } = createRegistry();
		const Position = component({ x: uint32 });
		const posId = createId(1, 0);
		components.register(Position, posId);

		let createdTableId = 0;
		let createdPageTableId = 0;
		let createdPageId = 0;

		onTableCreated.subscribe((table) => {
			createdTableId = table.id;
		});
		onTablePageCreated.subscribe((payload) => {
			createdPageTableId = payload[0];
			createdPageId = payload[1].id;
		});

		const table = registry.getOrCreateTable(new BigUint64Array([posId]));
		const page = registry.findOrCreateAvailablePage(table);

		expect(createdTableId).toBe(table.id);
		expect(createdPageTableId).toBe(table.id);
		expect(createdPageId).toBe(page.id);
	});

	it('indexes pair wildcard entries', () => {
		const { components, registry } = createRegistry();
		const relId = createId(1, 0);
		const targetId = createId(2, 0);
		components.register(component({ x: uint32 }), relId);
		const pairId = createPair(relId, targetId);

		registry.getOrCreateTable(new BigUint64Array([pairId]));
		const wildcardPair = createPair(WILDCARD_ID, WILDCARD_ID);
		const anyPair = createPair(ANY_ID, ANY_ID);

		expect(registry.getTablesForComponent(wildcardPair)?.size ?? 0).toBeGreaterThan(0);
		expect(registry.getTablesForComponent(anyPair)?.size ?? 0).toBeGreaterThan(0);
	});

	it('dispose clears registries', () => {
		const { registry } = createRegistry();
		registry.dispose();
		const table = registry.getTable(1);
		expect(table).toBeUndefined();
		expect(registry.getTablesForComponent(NIL_ID)?.size ?? 0).toBe(0);
	});
});
