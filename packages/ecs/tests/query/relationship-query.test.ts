import { describe, expect, expectTypeOf, it } from 'vitest';

import { Entity, ReadonlyTable, WILDCARD_ID, component, getIndex, relationship, tag } from '@dark-star/entities';
import type { EntityId } from '@dark-star/entities';
import { f32 } from '@dark-star/schema';

import { read, write } from '../../src/access';
import { entityLookup } from '../../src/entity-lookup';
import { query } from '../../src/query/query-builder';
import { system } from '../../src/system/system';
import { buildExecutionStages } from '../../src/system/system-schedule';
import { createWorld } from '../../src/world/world-builder';

describe('relationship queries', () => {
	it('binds a single target and batches its children as tables change', async () => {
		const ChildOf = relationship();
		const Children = query().with(ChildOf('$parent')).select(Entity);
		const world = await createWorld().registerComponent(ChildOf).build();

		try {
			const { registry } = world;
			const parents = [registry.createEntity(), registry.createEntity()];
			const children = Children.resolve(world);
			expectTypeOf<Parameters<typeof children.iterate>[0]>()
				.toEqualTypeOf<EntityId | Readonly<{ parent?: EntityId }> | undefined>();

			const [first, second] = parents.map((parent) => registry.createEntity([ChildOf(parent)]));
			const firstResult = children.iterate(parents[0]);
			const secondResult = children.iterate({ parent: parents[1] });
			expect(() => {
				// @ts-expect-error The binding key is inferred from '$parent'.
				children.iterate({ parnet: parents[0] });
			}).toThrow('Unknown relationship binding: parnet');

			expect(Array.from(firstResult, ([count, ids]) => ids.slice(0, count))).toEqual([new BigUint64Array([first])]);
			expect(Array.from(secondResult, ([count, ids]) => ids.slice(0, count))).toEqual([new BigUint64Array([second])]);

			registry.destroyEntity(parents[0]);
			const reused = registry.createEntity();
			const third = registry.createEntity([ChildOf(reused)]);
			expect(Array.from(firstResult)).toEqual([]);

			const anyParent = query().with(ChildOf(WILDCARD_ID)).select(Entity).resolve(world);
			const ids = new Set<EntityId>();
			anyParent.each((entity) => ids.add(entity.id));
			expect(ids).toEqual(new Set([second, third]));
		} finally {
			await world.dispose();
		}
	});

	it('infers separate input names and joins through the same station', async () => {
		const DockedTo = relationship();
		const Orbits = relationship();
		const Ship = tag();
		const Ships = query()
			.with(Ship, DockedTo('$station'), Orbits('$station', '$planet'))
			.select(Entity);
		const world = await createWorld()
			.registerComponent(DockedTo)
			.registerComponent(Orbits)
			.registerComponent(Ship)
			.build();

		try {
			const { registry } = world;
			const earth = registry.createEntity();
			const mars = registry.createEntity();
			const home = registry.createEntity([Orbits(earth)]);
			const other = registry.createEntity([Orbits(mars)]);
			const homeShip = registry.createEntity([Ship, DockedTo(home)]);
			const otherShip = registry.createEntity([Ship, DockedTo(other)]);
			const bothShip = registry.createEntity([Ship, DockedTo(home), DockedTo(other)]);

			const readShips = system([Ships], (ships) => {
				expectTypeOf<NonNullable<Parameters<typeof ships.iterate>[0]>>()
					.toEqualTypeOf<Readonly<{ station?: EntityId; planet?: EntityId }>>();
				const atEarth = new Set<EntityId>();
				ships.iterate({ planet: earth }).each((entity) => atEarth.add(entity.id));
				expect(atEarth).toEqual(new Set([homeShip, bothShip]));
			});
			readShips.fn(Ships.resolve(world));

			const ships = Ships.resolve(world);
			const all: EntityId[] = [];
			ships.iterate().each((entity) => all.push(entity.id));
			expect(all).toHaveLength(3);
			expect(new Set(all)).toEqual(new Set([homeShip, bothShip, otherShip]));
			expect(Array.from(ships.iterate({ planet: earth, station: other }))).toEqual([]);
		} finally {
			await world.dispose();
		}
	});

	it('walks cyclic graphs in both directions and writes only matched rows', async () => {
		const JumpTo = relationship();
		const Position = component({ x: f32 });
		const Health = component({ value: f32 }).asAoS();
		const world = await createWorld()
			.registerComponent(JumpTo)
			.registerComponent(Position)
			.registerComponent(Health)
			.build();

		try {
			const { registry } = world;
			const [unreached, destination] = [0, 1].map(() => registry.createEntity([Position, Health]));
			const middle = registry.createEntity([JumpTo(destination)]);
			const origin = registry.createEntity([JumpTo(middle)]);
			registry.attachComponent(middle, JumpTo(origin));

			const withinTwo = query()
				.with(Position, Health, JumpTo('$origin', '$this', { maxDepth: 2 }))
				.select(Entity, write(Position), write(Health))
				.resolve(world);

			for (const [count, ids, positions, health] of withinTwo.iterate(origin)) {
				expect(count).toBe(1);
				expect(ids[0]).toBe(destination);
				positions.x[0] = 5;
				health.value = 9;
			}

			expect(registry.getComponent(destination, Position)?.x).toBe(5);
			expect(registry.getComponent(unreached, Position)?.x).toBe(0);
			expect(registry.getComponent(destination, Health)?.value).toBe(9);
			expect(registry.getComponent(unreached, Health)?.value).toBe(0);

			const incoming = query()
				.with(JumpTo('$this', '$target', { maxDepth: Infinity }))
				.select(Entity)
				.resolve(world);
			const seen: EntityId[] = [];
			incoming.iterate(destination).each((entity) => seen.push(entity.id));
			expect(seen).toEqual([middle, origin]);

			const self = query().with(JumpTo('$this')).select(Entity).resolve(world);
			expect(Array.from(self.iterate())).toEqual([]);
			registry.attachComponent(unreached, JumpTo(unreached));
			const selfMatches: EntityId[] = [];
			self.iterate().each((entity) => selfMatches.push(entity.id));
			expect(selfMatches).toEqual([unreached]);
		} finally {
			await world.dispose();
		}
	});

	it('never follows a fixed traversal endpoint into its recycled entity', async () => {
		const ChildOf = relationship();
		await using world = await createWorld().registerComponent(ChildOf).build();
		const { registry } = world;
		const root = registry.createEntity();
		const child = registry.createEntity([ChildOf(root)]);
		const grandchild = registry.createEntity([ChildOf(child)]);
		const descendants = query().with(ChildOf('$this', root, { maxDepth: 2 })).select(Entity).resolve(world);
		const ids = () => Array.from(descendants.iterate(), ([count, rows]) => Array.from(rows.subarray(0, count))).flat();

		expect(new Set(ids())).toEqual(new Set([child, grandchild]));
		registry.destroyEntity(root);
		const replacement = registry.createEntity();
		expect(getIndex(replacement)).toBe(getIndex(root));
		expect(replacement).not.toBe(root);
		registry.attachComponent(child, ChildOf(replacement));

		expect(ids()).toEqual([]);
		const rebound = query().with(ChildOf('$this', replacement, { maxDepth: 2 })).select(Entity).resolve(world);
		const live: EntityId[] = [];
		rebound.iterate().each(({ id }) => live.push(id));
		expect(new Set(live)).toEqual(new Set([child, grandchild]));
	});

	it('batches shared descendants, skips the root row, and follows live topology', async () => {
		const ChildOf = relationship();
		const Leaf = tag();
		const world = await createWorld().registerComponent(ChildOf).registerComponent(Leaf).build();

		try {
			const { registry } = world;
			const descendants = query()
				.with(Leaf, ChildOf('$this', '$root', { maxDepth: 2 }))
				.select(Entity)
				.resolve(world);
			const root = registry.createEntity([Leaf]);
			const left = registry.createEntity([ChildOf(root)]);
			const right = registry.createEntity([ChildOf(root)]);
			const links = [ChildOf(left), ChildOf(right)];
			const first = registry.createEntity([Leaf, ...links]);
			registry.attachComponent(root, links[0]);
			registry.attachComponent(root, links[1]);
			const last = registry.createEntity([Leaf, ...links]);
			const deep = registry.createEntity([Leaf, ChildOf(last)]);

			const bound = descendants.iterate({ root });
			const batches = () => Array.from(bound, ([count, ids]) => Array.from(ids.subarray(0, count)));
			expect(batches()).toEqual([[first], [last]]);

			const unbounded = query()
				.with(Leaf, ChildOf('$this', root, { maxDepth: Infinity }))
				.select(Entity)
				.resolve(world);
			const visited: EntityId[] = [];
			unbounded.iterate().each((entity) => visited.push(entity.id));
			expect(visited).toEqual([first, last, deep]);

			registry.detachComponent(left, ChildOf(root));
			expect(batches()).toEqual([[first], [last]]);
			registry.detachComponent(right, ChildOf(root));
			expect(batches()).toEqual([]);
		} finally {
			await world.dispose();
		}
	});

	it('prevents sharding or concurrent scheduling when bound rows could overlap', () => {
		const Parent = tag();
		const Value = component({ value: f32 });
		const Other = component({ value: f32 });
		const ChildOf = relationship();
		const children = query().with(Value, ChildOf('$parent'));
		const reader = children.select(read(Value));
		const writer = children.select(write(Value));
		const parents = query().with(Parent, Value).select(write(Value));
		const independent = query().with(Other).select(write(Other));

		expect(parents.system([reader], () => {}).parallel().isParallel).toBe(false);
		expect(independent.system([reader], () => {}).parallel().isParallel).toBe(true);
		const updates = independent.system([writer], () => {}).parallel();
		expect(updates.isParallel).toBe(false);
		expect(updates.canRunInWorker).toBe(true);

		expect(writer.system(() => {}).parallel().isParallel).toBe(true);
		const descendants = query()
			.with(Value, ChildOf('$this', '$parent', { maxDepth: Infinity }))
			.select(write(Value));
		expect(descendants.system(() => {}).parallel().isParallel).toBe(false);

		const lookup = system([entityLookup(read(Value))], () => {});
		expect(buildExecutionStages([updates, lookup], { tableSets: [new Set([1]), new Set([2])] }))
			.toEqual([[0], [1]]);
	});

	it('binds whole-page relationship shards to their assigned pages', async () => {
		const ChildOf = relationship();
		const Position = component({ x: f32 });
		const world = await createWorld().registerComponent(ChildOf).registerComponent(Position).build();

		try {
			const { registry } = world;
			const parent = registry.createEntity();
			const otherParent = registry.createEntity();
			const child = registry.createEntity([ChildOf(parent), Position]);
			const otherChild = registry.createEntity([ChildOf(otherParent), Position]);
			const unrelated = registry.createEntity([Position]);
			const childTable = registry.getEntityTable(child)!;
			registry.createEntity(childTable.pageCapacity, [ChildOf(parent), Position]);
			const children = query().with(Position, ChildOf('$parent')).select(Entity, write(Position)).resolve(world);
			const cursor = children.createShardCursor();

			expect(new Set(children.query.tableIds)).toEqual(new Set([
				registry.getEntityTableId(child), registry.getEntityTableId(otherChild)
			]));
			cursor.setTables([registry.getEntityTable(otherChild)!]);
			expect(Array.from(cursor.result.iterate(parent))).toEqual([]);

			const shard = new ReadonlyTable(
				childTable.id, childTable.type, childTable.columnLayout,
				childTable.pageCapacity, childTable.pageBufferSize
			);
			const secondPage = childTable.pages[1];
			shard.pages.push(secondPage);
			cursor.setTables([shard]);
			const visits: EntityId[] = [];
			for (const [count, ids, position] of cursor.result.iterate(parent)) {
				expect(count).toBe(1);
				visits.push(ids[0]);
				position.x[0] = 5;
			}
			expect(visits).toEqual([secondPage.entities[0]]);
			expect(registry.getComponent(secondPage.entities[0], Position)?.x).toBe(5);
			expect(registry.getComponent(child, Position)?.x).toBe(0);
			expect(registry.getComponent(otherChild, Position)?.x).toBe(0);
			expect(registry.getComponent(unrelated, Position)?.x).toBe(0);
		} finally {
			await world.dispose();
		}
	});
});
