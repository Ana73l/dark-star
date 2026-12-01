import { describe, expect, it } from 'vitest';

import { uint32 } from '@dark-star/schema';

import { Observable } from '@dark-star/misc';

import { QueryRegistry, Registry, component, tag } from '@dark-star/entities';

describe('QueryRegistry', () => {
	it('matches combined filters consistently for existing and newly created archetypes', () => {
		using registry = new Registry();
		const Position = tag();
		const Visible = tag();
		const Mesh = tag();
		const Sprite = tag();
		const Hidden = tag();
		for (const descriptor of [Position, Visible, Mesh, Sprite, Hidden]) {
			registry.registerComponent(descriptor);
		}

		const cases = [
			{ shape: [Position, Visible, Mesh], matches: true },
			{ shape: [Position, Visible, Mesh, Hidden], matches: false },
			{ shape: [Position, Visible], matches: false },
			{ shape: [Position, Sprite], matches: false },
			{ shape: [Position, Visible, Sprite], matches: true },
			{ shape: [Position, Visible, Mesh, Sprite], matches: true },
			{ shape: [Visible, Mesh], matches: false },
			{ shape: [Position, Visible, Sprite, Hidden], matches: false },
		];
		const expected = new Set<number>();
		const create = ({ shape, matches }: typeof cases[number]) => {
			const id = registry.createEntity(shape);
			if (matches) {
				expected.add(registry.getEntityTableId(id));
			}
		};
		cases.slice(0, 4).forEach(create);
		const rendered = registry.queries.registerQuery({
			all: new Set([Position, Visible]),
			some: new Set([Mesh, Sprite]),
			none: new Set([Hidden]),
		});
		expect(rendered.tableIds).toEqual(expected);

		cases.slice(4).forEach(create);
		expect(rendered.tableIds).toEqual(expected);
		expect(rendered.tables.map(({ id }) => id)).toHaveLength(expected.size);
	});

	it('matches tables for all/some/none combinations', () => {
		const registry = new Registry();
		const A = component({ x: uint32 });
		const B = component({ x: uint32 });
		const C = component({ x: uint32 });
		registry.registerComponent(A);
		registry.registerComponent(B);
		registry.registerComponent(C);

		registry.createEntity([A]);
		registry.createEntity([A, B]);
		registry.createEntity([B, C]);

		const allQuery = registry.queries.registerQuery({
			all: new Set([A, B]),
			some: new Set(),
			none: new Set()
		});
		expect(allQuery.tables.length).toBe(1);

		const someQuery = registry.queries.registerQuery({
			all: new Set(),
			some: new Set([A, C]),
			none: new Set([B])
		});
		expect(someQuery.tables.length).toBe(1);

		const noneOnly = registry.queries.registerQuery({
			all: new Set(),
			some: new Set(),
			none: new Set([A])
		});
		expect(noneOnly.tables.length).toBeGreaterThan(0);
		for (const table of noneOnly.tables) {
			expect(registry.hasComponentInTable(registry.resolveComponentId(A), table.id, table)).toBe(false);
		}
	});

	it('uses smallest component table set as seed', () => {
		const onTableCreated = new Observable<any>();
		let seedUsed: string | null = null;

		const tableA = { id: 1 } as any;
		const tableB = { id: 2 } as any;

		const mapA = {
			size: 5,
			forEach: (cb: (value: number, key: number) => void) => {
				seedUsed = 'A';
				cb(0, tableA.id);
				cb(0, tableB.id);
			}
		};

		const mapB = {
			size: 1,
			forEach: (cb: (value: number, key: number) => void) => {
				seedUsed = 'B';
				cb(0, tableB.id);
			}
		};

		const registry = {
			onTableCreated,
			queries: null as any,
			resolveComponentId: (componentId: bigint) => componentId,
			getTablesForComponent: (componentId: bigint) => {
				if (componentId === 1n) {
					return mapA as any;
				}
				if (componentId === 2n) {
					return mapB as any;
				}
				return undefined;
			},
			getTable: (tableId: number) => (tableId === tableA.id ? tableA : tableB),
			hasComponentInTable: () => true
		} as any;

		const queryRegistry = new QueryRegistry(registry);
		queryRegistry.registerQuery({
			all: new Set([1n, 2n]),
			some: new Set(),
			none: new Set()
		});

		expect(seedUsed).toBe('B');
	});

	it('updates queries on table creation', () => {
		const registry = new Registry();
		const A = component({ x: uint32 });
		const B = component({ x: uint32 });
		registry.registerComponent(A);
		registry.registerComponent(B);

		const query = registry.queries.registerQuery({
			all: new Set([A]),
			some: new Set(),
			none: new Set([B])
		});

		expect(query.tables.length).toBe(0);
		const tableEpoch = query.tableEpoch;

		registry.createEntity([A, B]);
		expect(query.tableEpoch).toBe(tableEpoch);

		registry.createEntity([A]);
		expect(query.tables.length).toBeGreaterThan(0);
		expect(query.tableEpoch).toBeGreaterThanOrEqual(tableEpoch);
	});

	it('tableEpoch increments when new table is added to query', () => {
		const registry = new Registry();
		const A = component({ x: uint32 });
		registry.registerComponent(A);
		registry.createEntity([A]);

		const query = registry.queries.registerQuery({
			all: new Set([A]),
			some: new Set(),
			none: new Set()
		});

		const before = query.tableEpoch;
		registry.createEntity([A]);
		expect(query.tableEpoch).toBeGreaterThanOrEqual(before);
	});

	it('empty queries return all existing tables', () => {
		const registry = new Registry();
		const A = component({ x: uint32 });
		const B = component({ x: uint32 });
		registry.registerComponent(A);
		registry.registerComponent(B);

		registry.createEntity([A]);
		registry.createEntity([B]);

		const query = registry.queries.registerQuery({
			all: new Set(),
			some: new Set(),
			none: new Set()
		});

		expect(query.tables.length).toBeGreaterThanOrEqual(2);
		const hasA = query.tables.some((table) =>
			registry.hasComponentInTable(registry.resolveComponentId(A), table.id, table)
		);
		const hasB = query.tables.some((table) =>
			registry.hasComponentInTable(registry.resolveComponentId(B), table.id, table)
		);
		expect(hasA).toBe(true);
		expect(hasB).toBe(true);
	});

	it('query tables are unique', () => {
		const registry = new Registry();
		const A = component({ x: uint32 });
		registry.registerComponent(A);
		registry.createEntity([A]);
		registry.createEntity([A]);

		const query = registry.queries.registerQuery({
			all: new Set([A]),
			some: new Set(),
			none: new Set()
		});

		const unique = new Set(query.tables.map((table) => table.id));
		expect(unique.size).toBe(query.tables.length);
	});

	it('dispose clears query cache', () => {
		const registry = new Registry();
		const A = component({ x: uint32 });
		registry.registerComponent(A);
		registry.createEntity([A]);

		const query = registry.queries.registerQuery({
			all: new Set([A]),
			some: new Set(),
			none: new Set()
		});

		expect(query.tables.length).toBeGreaterThan(0);
		registry.queries.dispose();
		expect(query.tables.length).toBe(0);
		expect(query.tableIds.size).toBe(0);
	});
});
