import { describe, expect, it, vi } from 'vitest';

import { string8, uint32 } from '@dark-star/schema';

import {
	Prefab,
	EcsSingleton,
	NIL_ID,
	Registry,
	WILDCARD_ID,
	ANY_ID,
	prefab,
	component,
	createId,
	getGeneration,
	getIndex,
	relationship,
	singleton,
	tag
} from '@dark-star/entities';

describe('Registry integration', () => {
	it('reports a page move once and keeps individual edits on the single-entity path', () => {
		using registry = new Registry();
		const Ready = tag();
		const ready = registry.registerComponent(Ready);
		const single = registry.createEntity();
		const source = registry.getEntityTable(single);
		const attach = { ids: [ready], size: 1 };
		const record = vi.fn();
		const recordBatch = vi.fn((rows: ArrayLike<bigint>, start: number, end: number) => {
			return Array.from(rows).slice(start, end);
		});
		const recorder = { record, recordBatch };

		registry.applyEdits([], new Map([[single, { destroy: false, attach }]]), recorder);
		const destination = registry.getEntityTable(single);
		expect(record).toHaveBeenCalledWith(single, source, destination);
		expect(recordBatch).not.toHaveBeenCalled();

		const ids = Array.from({ length: 16 }, () => registry.createEntity());
		registry.applyEdits([], new Map(ids.map((id) => [id, { destroy: false, attach }])), recorder);
		expect(record).toHaveBeenCalledTimes(1);
		expect(recordBatch).toHaveBeenCalledTimes(1);
		expect(recordBatch).toHaveBeenCalledWith(expect.anything(), 0, ids.length, source, destination);
		expect(recordBatch).toHaveReturnedWith(ids);
	});

	it('uses the assigned revision for component writes and row membership changes', () => {
		using registry = new Registry({ trackChanges: true });
		const Position = component({ x: uint32 });
		const componentId = registry.registerComponent(Position);
		const id = registry.createEntity([Position]);
		const table = registry.getEntityTable(id)!;
		const page = table.pages[0];
		const column = registry.getComponentColumnIndex(componentId, table.id);
		expect(registry.getWriteRevision()).toBe(0);
		expect(page.getChangeRevision(0)).toBe(0);

		registry.setComponent(id, Position, { x: 1 });
		expect(page.getChangeRevision(column)).toBe(0);

		registry.setWriteRevision(2);
		registry.setComponent(id, Position, { x: 2 });
		registry.setComponent(id, Position, { x: 3 });
		expect(page.getChangeRevision(column)).toBe(2);
		expect(registry.getWriteRevision()).toBe(2);

		registry.setWriteRevision(3);
		expect(registry.getComponent(id, Position, true)?.x).toBe(3);
		expect(page.getChangeRevision(column)).toBe(2);
		registry.getComponent(id, Position)!.x = 4;
		expect(page.getChangeRevision(column)).toBe(3);

		registry.setWriteRevision(4);
		registry.destroyEntity(id);
		expect(page.getChangeRevision(0)).toBe(4);
		expect(page.getChangeRevision(column)).toBe(3);
	});

	it('looks up the new row when a cold transition observer compacts the source page', () => {
		const registry = new Registry();
		const Position = component({ x: uint32 });
		const Added = component({ value: uint32 });
		registry.registerComponent(Position);
		registry.registerComponent(Added);

		const first = registry.createEntity([Position]);
		const moved = registry.createEntity([Position]);
		registry.setComponent(moved, Position, { x: 42 });
		registry.onTableCreated.once(() => registry.destroyEntity(first));

		registry.attachComponent(moved, Added, { value: 7 });

		expect(registry.exists(first)).toBe(false);
		expect(registry.getComponent(moved, Position)?.x).toBe(42);
		expect(registry.getComponent(moved, Added)?.value).toBe(7);
	});

	it('resolves an immutable prefab per registry and initializes selected components', () => {
		const Position = component({ x: uint32 });
		const Marker = tag();
		const Health = component({ value: uint32 }).asAoS();
		const Base = prefab().with(Position).with(Marker);
		const Shape = Base.with(Health);
		const first = new Registry();
		const second = new Registry();
		for (const component of [Health, Marker, Position]) {
			first.registerComponent(component);
		}
		for (const component of [Position, Marker, Health]) {
			second.registerComponent(component);
		}

		expect(Shape).toBeInstanceOf(Prefab);
		expect(Shape.with).toBe(Base.with);
		expect(Object.isFrozen(Shape)).toBe(true);
		expect(Object.isFrozen(Shape.components)).toBe(true);
		expect(Base.components).toEqual([Position, Marker]);
		expect(() => Shape.with(Position)).toThrow('duplicate components');

		for (const registry of [first, second]) {
			const id = registry.createEntity(Shape, [Position, Health], (position, health) => {
				position.x = 17;
				health.value = 42;
			});
			const other = registry.createEntity([Health, Position, Marker], (health, position) => {
				health.value = 12;
				position.x = 8;
			});

			expect(registry.getComponent(id, Position)?.x).toBe(17);
			expect(registry.getComponent(id, Health)?.value).toBe(42);
			expect(registry.getComponent(other, Position)?.x).toBe(8);
			expect(registry.getComponent(other, Health)?.value).toBe(12);
			expect(registry.getEntityTable(id)).toBe(registry.getEntityTable(other));
		}
	});

	it('fills prepared pages and discards the row whose initializer throws', () => {
		const registry = new Registry();
		const Data = component({ x: uint32, y: uint32 });
		registry.registerComponent(Data);
		const Shape = prefab().with(Data);
		const seed = registry.createEntity(Shape);
		const table = registry.getEntityTable(seed)!;

		registry.createEntity(table.pageCapacity, Shape, [Data], (value, i) => {
			value.x = i + 1;
		});

		expect(table.pages.map(page => page.count)).toEqual([table.pageCapacity, 1]);
		const lastPage = table.pages[1];
		expect(registry.getComponent(lastPage.entities[0], Data)?.x).toBe(table.pageCapacity);
		expect(() => registry.createEntity(Shape, [Data], value => {
			value.y = 27;
			throw new Error('initializer failed');
		})).toThrow('initializer failed');
		expect(lastPage.count).toBe(1);

		const next = registry.createEntity(Shape);
		expect(registry.getComponent(next, Data)).toMatchObject({ x: 0, y: 0 });
	});

	it('creates entities and stores them in tables', () => {
		const registry = new Registry();
		const Position = component({ x: uint32 });
		registry.registerComponent(Position);

		const entity = registry.createEntity();
		expect(registry.exists(entity)).toBe(true);

		const withPosition = registry.createEntity([Position]);
		expect(registry.hasComponent(withPosition, Position)).toBe(true);

		const componentId = createId(200, 0);
		const withId = registry.createEntity([componentId]);
		expect(registry.hasComponent(withId, componentId)).toBe(true);
	});

	it('keeps empty component lists and root table types isolated between registries', () => {
		const first = new Registry();
		const second = new Registry();
		const componentId = first.registerComponent(component({ x: uint32 }));

		first.resolveComponentIds([]).push(componentId);

		expect(first.resolveComponentIds([])).toEqual([]);
		expect(second.resolveComponentIds([])).toEqual([]);
		const firstType = first.getEntityTable(first.createEntity())!.type;
		const secondType = second.getEntityTable(second.createEntity())!.type;
		expect(firstType).toHaveLength(0);
		expect(secondType).toHaveLength(0);
		expect(firstType).not.toBe(secondType);
	});

	it('createEntity rejects unregistered component objects', () => {
		const registry = new Registry();
		const Position = component({ x: uint32 });
		expect(() => {
			registry.createEntity([Position]);
		}).toThrowError('Component not registered');
	});

	it('registerComponent returns stable ids', () => {
		const registry = new Registry();
		const Position = component({ x: uint32 });
		const first = registry.registerComponent(Position);
		const second = registry.registerComponent(Position);
		expect(first).toBe(second);
	});

	it('enforces singleton target rules', () => {
		const registry = new Registry();
		const Singleton = singleton({ x: uint32 });
		registry.registerComponent(Singleton);

		expect(() => {
			registry.createEntity([Singleton]);
		}).toThrowError('Singleton components can only be added to themselves');

		const singletonId = registry.getComponentId(Singleton);
		expect(registry.hasComponent(singletonId, EcsSingleton)).toBe(true);
	});

	it('attaches, detaches, and preserves component data', () => {
		const registry = new Registry();
		const Position = component({ x: uint32 });
		const Velocity = component({ x: uint32 });
		registry.registerComponent(Position);
		registry.registerComponent(Velocity);

		const entity = registry.createEntity([Position]);
		registry.setComponent(entity, Position, { x: 10 });
		const beforeTable = registry.getEntityTableId(entity);

		registry.attachComponent(entity, Velocity, { x: 5 });
		const afterTable = registry.getEntityTableId(entity);
		expect(afterTable).not.toBe(beforeTable);
		expect(registry.getComponent(entity, Position)?.x).toBe(10);
		expect(registry.getComponent(entity, Velocity)?.x).toBe(5);

		const stableTable = registry.getEntityTableId(entity);
		const stableData = registry.getComponent(entity, Velocity)?.x ?? 0;
		registry.attachComponent(entity, Velocity, { x: 7 });
		expect(registry.getEntityTableId(entity)).toBe(stableTable);
		expect(registry.getComponent(entity, Velocity)?.x).toBe(7);

		registry.attachComponent(entity, Velocity);
		expect(registry.getComponent(entity, Velocity)?.x).toBe(7);
		expect(registry.getComponent(entity, Velocity)?.x).not.toBe(stableData);

		registry.detachComponent(entity, Velocity);
		expect(registry.hasComponent(entity, Velocity)).toBe(false);
	});

	it('setComponent and setComponentInTable respect table membership', () => {
		const registry = new Registry();
		const Position = component({ x: uint32 });
		const Velocity = component({ x: uint32 });
		registry.registerComponent(Position);
		registry.registerComponent(Velocity);

		const entity = registry.createEntity([Position]);
		const table = registry.getEntityTable(entity)!;

		registry.setComponent(entity, Position, { x: 3 });
		expect(registry.getComponent(entity, Position)?.x).toBe(3);

		registry.setComponent(entity, Velocity, { x: 9 });
		expect(registry.hasComponent(entity, Velocity)).toBe(false);

		registry.setComponentInTable(entity, Position, table, { x: 4 });
		expect(registry.getComponent(entity, Position)?.x).toBe(4);

		const otherTable = registry.tableWith(table, registry.getComponentId(Velocity));
		registry.setComponentInTable(entity, Position, otherTable, { x: 6 });
		expect(registry.getComponent(entity, Position)?.x).toBe(4);
	});

	it('setComponent enforces singleton target rule', () => {
		const registry = new Registry();
		const Singleton = singleton({ x: uint32 });
		registry.registerComponent(Singleton);
		const entity = registry.createEntity();
		expect(() => {
			registry.setComponent(entity, Singleton, { x: 1 });
		}).toThrowError('Singleton components can only be added to themselves');
	});

	it('getComponent returns readonly views when requested and null for unknown', () => {
		const registry = new Registry();
		const Position = component({ x: uint32 });
		registry.registerComponent(Position);
		const entity = registry.createEntity([Position]);
		registry.setComponent(entity, Position, { x: 8 });

		const data = registry.getComponent(entity, Position, true);
		expect(data?.x).toBe(8);
		const readonlyDescriptor = data
			? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(data), 'x')
			: null;
		expect(readonlyDescriptor?.set).toBeUndefined();

		const unknownId = createId(999, 0);
		expect(registry.getComponent(entity, unknownId)).toBeNull();
		const unknownComponent = component({ x: uint32 });
		expect(registry.getComponent(entity, unknownComponent)).toBeNull();
	});

	it('getComponent returns data for AoS components', () => {
		const registry = new Registry();
		const Position = component({ x: uint32 }).asAoS();
		registry.registerComponent(Position);
		const entity = registry.createEntity([Position]);
		registry.setComponent(entity, Position, { x: 11 });
		const data = registry.getComponent(entity, Position);
		expect(data?.x).toBe(11);
	});

	it('registry accessors return defaults for unknown ids', () => {
		const registry = new Registry();
		const Position = component({ x: uint32 });
		const positionId = registry.registerComponent(Position);

		expect(registry.getComponentId(component({ x: uint32 }))).toBe(NIL_ID);
		expect(registry.getComponentById(createId(999, 0))).toBeNull();
		expect(registry.getTablesForComponent(createId(999, 0))).toBeUndefined();
		expect(registry.getComponentColumnIndex(createId(999, 0), 1)).toBe(-1);

		const entity = registry.createEntity([Position]);
		const table = registry.getEntityTable(entity);
		expect(table).toBeDefined();

		const missing = createId(999, 0);
		expect(registry.getEntityTable(missing)).toBeUndefined();
		expect(registry.getEntityTableId(missing)).toBe(0);
		expect(registry.hasComponent(missing, positionId)).toBe(false);
		const MissingComponent = component({ x: uint32 });
		expect(registry.hasComponent(entity, MissingComponent)).toBe(false);
	});

	it('destroys entities and compacts pages', () => {
		const registry = new Registry();
		const Position = component({ x: uint32 });
		registry.registerComponent(Position);

		const first = registry.createEntity([Position]);
		const second = registry.createEntity([Position]);
		registry.setComponent(first, Position, { x: 1 });
		registry.setComponent(second, Position, { x: 2 });

		registry.destroyEntity(first);
		expect(registry.exists(first)).toBe(false);
		expect(registry.exists(second)).toBe(true);

		const data = registry.getComponent(second, Position);
		expect(data?.x).toBe(2);
	});

	it('destroyEntity releases ids for reuse', () => {
		const registry = new Registry();
		const entity = registry.createEntity();
		const index = getIndex(entity);
		const generation = getGeneration(entity);
		registry.destroyEntity(entity);

		const reused = registry.createEntity();
		expect(getIndex(reused)).toBe(index);
		expect(getGeneration(reused)).toBe(generation + 1);
	});

	it('moves entities between tables explicitly', () => {
		const registry = new Registry();
		const A = component({ x: uint32 });
		const B = component({ x: uint32 });
		registry.registerComponent(A);
		registry.registerComponent(B);

		const entity = registry.createEntity([A]);
		registry.setComponent(entity, A, { x: 1 });
		const tableWithA = registry.getEntityTable(entity)!;
		const tableWithAB = registry.tableWith(tableWithA, registry.getComponentId(B));

		registry.moveEntity(entity, tableWithAB);
		expect(registry.getEntityTableId(entity)).toBe(tableWithAB.id);
		expect(registry.getComponent(entity, A)?.x).toBe(1);
	});

	it('moves a singleton into its own storage and rejects a table containing other entities', () => {
		using registry = new Registry();
		const Config = singleton({ value: uint32 });
		const Position = component({ x: uint32 });
		const OnlyConfig = tag();
		const configId = registry.registerComponent(Config);
		registry.registerComponent(OnlyConfig);
		registry.registerComponent(Position);

		registry.attachComponent(configId, OnlyConfig);
		const singletonSource = registry.getEntityTable(configId)!;
		const singletonDestination = registry.tableWith(singletonSource, configId);
		registry.moveTable(singletonSource, singletonSource);
		registry.moveTable(singletonSource, singletonDestination);
		expect(registry.getEntityTable(configId)).toBe(singletonDestination);
		expect(registry.getComponent(configId, Config)?.value).toBe(0);

		const entity = registry.createEntity([Position], (position) => {
			position.x = 23;
		});
		const source = registry.getEntityTable(entity)!;
		const destination = registry.tableWith(source, configId);
		expect(() => registry.moveTable(source, destination)).toThrow('Singleton components can only be added to themselves');
		expect(registry.getEntityTable(entity)).toBe(source);
		expect(registry.getComponent(entity, Position)?.x).toBe(23);
		expect(registry.hasComponent(entity, Config)).toBe(false);
	});

	it('moves a whole table across page layouts and reuses its cleared source pages', () => {
		using registry = new Registry({ trackChanges: true });
		const Position = component({ x: uint32 });
		const Health = component({ value: uint32 }).asAoS();
		const Name = component({ text: string8(64) });
		for (const descriptor of [Position, Health, Name]) {
			registry.registerComponent(descriptor);
		}

		const shape = prefab().with(Position).with(Health);
		const first = registry.createEntity(shape, [Position, Health], (position, health) => {
			position.x = 1;
			health.value = 2;
		});
		const source = registry.getEntityTable(first)!;
		registry.createEntity(source.pageCapacity + 2, shape, [Position, Health], (position, health, index) => {
			position.x = index + 2;
			health.value = position.x * 2;
		});
		const pages = source.pages.slice();
		const ids = pages.flatMap((page) => [...page.entities.subarray(0, page.count)]);
		const existing = registry.createEntity(shape.with(Name), [Name], name => {
			name.text = 'existing';
		});
		const destination = registry.getEntityTable(existing)!;
		expect(destination.pageCapacity).toBeLessThan(source.pageCapacity);

		registry.setWriteRevision(5);
		registry.moveTable(source, destination);

		expect(pages.every((page) => page.empty && page.getChangeRevision(0) === 5)).toBe(true);
		expect(destination.pages.every((page) => page.getChangeRevision(0) === 5)).toBe(true);
		expect(registry.getComponent(existing, Name, true)?.text).toBe('existing');
		for (const [index, id] of ids.entries()) {
			expect(registry.getEntityTable(id)).toBe(destination);
			expect(registry.getComponent(id, Position, true)?.x).toBe(index + 1);
			expect(registry.getComponent(id, Health, true)?.value).toBe(2 * (index + 1));
			expect(registry.getComponent(id, Name, true)?.text).toBe('');
		}

		const reused = registry.createEntity(shape);
		expect(source.pages).toEqual(pages);
		expect(registry.getComponent(reused, Position, true)?.x).toBe(0);
		expect(registry.getComponent(reused, Health, true)?.value).toBe(0);
	});

	it('moveEntity to same table is a no-op', () => {
		const registry = new Registry();
		const A = component({ x: uint32 });
		registry.registerComponent(A);
		const entity = registry.createEntity([A]);
		const table = registry.getEntityTable(entity)!;

		let beforePage = -1;
		let beforeRow = -1;
		for (let pageIndex = 0; pageIndex < table.pages.length; pageIndex++) {
			const page = table.pages[pageIndex];
			if (!page) {
				continue;
			}

			for (let row = 0; row < page.count; row++) {
				if (page.entities[row] === entity) {
					beforePage = pageIndex;
					beforeRow = row;
				}
			}
		}

		registry.moveEntity(entity, table);

		let afterPage = -1;
		let afterRow = -1;
		for (let pageIndex = 0; pageIndex < table.pages.length; pageIndex++) {
			const page = table.pages[pageIndex];
			if (!page) {
				continue;
			}

			for (let row = 0; row < page.count; row++) {
				if (page.entities[row] === entity) {
					afterPage = pageIndex;
					afterRow = row;
				}
			}
		}

		expect(afterPage).toBe(beforePage);
		expect(afterRow).toBe(beforeRow);
	});

	it('resolves pair component ids and removes pairs targeting destroyed entities', () => {
		const registry = new Registry();
		const Rel = relationship({ x: uint32 });
		registry.registerComponent(Rel);

		const target = registry.createEntity();
		const pairComponent = Rel(target);
		const pairId = registry.resolveComponentId(pairComponent);

		const owner = registry.createEntity([pairId]);
		expect(registry.hasComponent(owner, pairId)).toBe(true);

		registry.destroyEntity(target);
		expect(registry.hasComponent(owner, pairId)).toBe(false);
	});

	it('resolveComponentId validates relations and targets', () => {
		const registry = new Registry();
		const Rel = relationship({ x: uint32 });
		const Target = component({ x: uint32 });

		expect(() => {
			registry.resolveComponentId(Rel);
		}).toThrowError('Component not registered');

		registry.registerComponent(Rel);
		registry.registerComponent(Target);

		const pair = Rel(Target);
		const pairId = registry.resolveComponentId(pair);
		expect(pairId).not.toBe(NIL_ID);

		const missingTarget = createId(999, 0);
		const missingTargetPair = Rel(missingTarget);
		expect(() => {
			registry.resolveComponentId(missingTargetPair);
		}).toThrowError('Component not registered');
	});

	it('registerComponent rejects pair components', () => {
		const registry = new Registry();
		const Rel = relationship({ x: uint32 });
		const Target = component({ x: uint32 });
		registry.registerComponent(Rel);
		registry.registerComponent(Target);
		const pair = Rel(Target);
		expect(() => {
			registry.registerComponent(pair);
		}).toThrowError('Pair components cannot be registered');
	});

	it('getComponent returns null for tag components', () => {
		const registry = new Registry();
		const Tag = component();
		registry.registerComponent(Tag);
		const entity = registry.createEntity([Tag]);
		expect(registry.getComponent(entity, Tag)).toBeNull();
	});

	it('attachComponent rejects unregistered components', () => {
		const registry = new Registry();
		const Position = component({ x: uint32 });
		const entity = registry.createEntity();
		expect(() => {
			registry.attachComponent(entity, Position);
		}).toThrowError('Component not registered');
	});

	it('no-op behavior for missing entities', () => {
		const registry = new Registry();
		const Position = component({ x: uint32 });
		registry.registerComponent(Position);
		const missing = createId(999, 0);

		expect(() => {
			registry.detachComponent(missing, Position);
		}).not.toThrow();
		expect(() => {
			registry.setComponent(missing, Position, { x: 1 });
		}).not.toThrow();
		expect(() => {
			registry.destroyEntity(missing);
		}).not.toThrow();

		const entity = registry.createEntity();
		expect(() => {
			registry.detachComponent(entity, Position);
		}).not.toThrow();
		expect(registry.hasComponent(entity, Position)).toBe(false);
	});

	it('resolveComponentId accepts wildcard/any targets', () => {
		const registry = new Registry();
		const Rel = relationship({ x: uint32 });
		registry.registerComponent(Rel);
		const wildcardPair = Rel(WILDCARD_ID);
		const anyPair = Rel(ANY_ID);

		const wildcardId = registry.resolveComponentId(wildcardPair);
		const anyId = registry.resolveComponentId(anyPair);
		expect(wildcardId).not.toBe(NIL_ID);
		expect(anyId).not.toBe(NIL_ID);
	});

	it('exposes observables and disposes cleanly', () => {
		const registry = new Registry();
		let tableCreated = 0;
		let tablePageCreated = 0;
		let entityPageCreated = 0;

		registry.onTableCreated.subscribe(() => {
			tableCreated++;
		});
		registry.onTablePageCreated.subscribe(() => {
			tablePageCreated++;
		});
		registry.onEntityIndexPageCreated.subscribe(() => {
			entityPageCreated++;
		});

		const Position = component({ x: uint32 });
		registry.registerComponent(Position);
		registry.createEntity([Position]);

		expect(tableCreated).toBeGreaterThan(0);
		expect(tablePageCreated).toBeGreaterThan(0);
		expect(entityPageCreated).toBeGreaterThanOrEqual(0);

		registry.dispose();
		expect(registry.queries).toBeDefined();
	});

	it('shared buffer path allocates SharedArrayBuffer', () => {
		if (typeof SharedArrayBuffer === 'undefined') {
			return;
		}

		const registry = new Registry({ useSharedBuffer: true });
		const entity = registry.createEntity();
		expect(registry.exists(entity)).toBe(true);

		const table = registry.getEntityTable(entity);
		if (table) {
			const page = table.pages[0];
			expect(page?.buffer instanceof SharedArrayBuffer).toBe(true);
		}
	});
});
