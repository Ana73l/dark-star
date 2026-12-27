import { describe, expect, expectTypeOf, it } from 'vitest';

import { Entity, QueryBuilder, prefab, component, createWorld, f32, query, read, tag, write } from '@dark-star/ecs';

describe('Page change filters', () => {
	it('honors change filters and membership revisions when borrowing a page directly', async () => {
		const Position = component({ x: f32 });
		const Velocity = component({ x: f32 });
		await using world = await createWorld().registerComponent(Position).registerComponent(Velocity).build();
		const changed = query().withChanged(Position).select(read(Position)).resolve(world);
		const writable = query().with(Position, Velocity).select(read(Position), write(Velocity)).resolve(world);
		const entity = world.registry.createEntity([Position, Velocity]);
		const table = world.registry.getEntityTable(entity)!;
		const page = table.pages[0];
		const positionColumn = world.registry.getComponentColumnIndex(world.registry.getComponentId(Position), table.id);
		const velocityColumn = world.registry.getComponentColumnIndex(world.registry.getComponentId(Velocity), table.id);
		const membership = page.getChangeRevision(0);

		expect(changed.getPage(table.id, page.id, membership)?.[0]).toBe(1);
		// Looking up one page does not consume an entire independent observation.
		expect([...changed]).toHaveLength(1);
		expect(changed.getPage(table.id, page.id)).toBeUndefined();
		const positionRevision = page.getChangeRevision(positionColumn);
		const velocityRevision = page.getChangeRevision(velocityColumn);
		await world.tick();
		const [count, , velocity] = writable.getPage(table.id, page.id, membership)!;
		expect(count).toBe(1);
		velocity.x[0] = 8;
		expect(page.getChangeRevision(positionColumn)).toBe(positionRevision);
		expect(page.getChangeRevision(velocityColumn)).toBeGreaterThan(velocityRevision);
		expect(world.registry.getComponent(entity, Velocity)?.x).toBe(8);

		world.registry.createEntity([Position, Velocity]);
		expect(writable.getPage(table.id, page.id, membership)).toBeUndefined();
		expect(writable.getPage(table.id, page.id)?.[0]).toBe(2);
		expect(changed.getPage(table.id, page.id)?.[0]).toBe(2);
	});

	it('watches data without selecting it and distinguishes all, any, and unchanged', async () => {
		const Position = component({ x: f32 });
		const Velocity = component({ speed: f32 });
		const Other = tag();
		const all: bigint[] = [];
		const any: bigint[] = [];
		const stable: bigint[] = [];
		const allObserver = QueryBuilder.withChanged(Position, Velocity).select(Entity).system((pages) => {
			pages.each((entity) => all.push(entity.id));
		});
		const anyObserver = QueryBuilder.withAnyChanged(Position, Velocity).withAny(Other).select(Entity).system((pages) => {
			for (const [count, ids] of pages) {
				for (let row = 0; row < count; row++) {
					any.push(ids[row]);
				}
			}
		});
		const stableObserver = QueryBuilder.withoutChanged(Position, Velocity).select(Entity).system((pages) => {
			pages.each((entity) => stable.push(entity.id));
		});
		const world = await createWorld()
			.registerComponent(Position)
			.registerComponent(Velocity)
			.registerComponent(Other)
			.registerSystem(allObserver)
			.registerSystem(anyObserver)
			.registerSystem(stableObserver)
			.build();

		try {
			const { registry } = world;
			const first = registry.createEntity([Position, Velocity, Other]);
			const alternate = registry.createEntity([Velocity, Other]);
			const unrelated = registry.createEntity([Position, Velocity]);
			registry.createEntity([Other]);
			await world.tick();
			expect(all.splice(0)).toEqual([first, unrelated]);
			expect(any.splice(0)).toEqual([first, alternate]);
			expect(stable.splice(0)).toEqual([]);

			registry.setComponent(first, Position, { x: 1 });
			registry.setComponent(alternate, Velocity, { speed: 2 });
			await world.tick();
			expect(all.splice(0)).toEqual([]);
			expect(any.splice(0)).toEqual([first, alternate]);
			expect(stable.splice(0)).toEqual([unrelated]);

			await world.tick();
			expect(any.splice(0)).toEqual([]);
			expect(stable.splice(0)).toEqual([first, unrelated]);

			registry.setComponent(first, Position, { x: 3 });
			registry.setComponent(first, Velocity, { speed: 4 });
			await world.tick();
			expect(all.splice(0)).toEqual([first]);
			expect(any.splice(0)).toEqual([first]);
			expect(stable.splice(0)).toEqual([unrelated]);
		} finally {
			await world.dispose();
		}
	});

	it('filters pages independently and records deferred writes and row membership edits', async () => {
		const Position = component({ x: f32 });
		const Body = prefab().with(Position);
		const changed = Body.query().withChanged(Position).select(Entity, read(Position));
		const world = await createWorld().registerComponent(Position).build();

		try {
			const { registry } = world;
			const first = registry.createEntity(Body);
			const capacity = registry.getEntityTable(first)!.pageCapacity;
			registry.createEntity(capacity, Body);
			const later = registry.createEntity(Body);
			const consumer = changed.resolve(world);
			const other = changed.resolve(world);
			const counts = (result: typeof consumer): number[] => {
				const rows: number[] = [];
				for (const [count] of result) {
					rows.push(count);
				}
				return rows;
			};

			expect(consumer[Symbol.iterator]().next().done).toBe(false);
			expect(counts(consumer)).toEqual([capacity, 2]);
			expect(counts(consumer)).toEqual([]);
			expect(counts(other)).toEqual([capacity, 2]);

			world.commands.attach(later, Position, { x: 3 });
			await world.sync.commit();
			expect(counts(consumer)).toEqual([2]);
			expect(counts(other)).toEqual([2]);

			registry.destroyEntity(later);
			expect(counts(consumer)).toEqual([1]);
			expect(counts(consumer)).toEqual([]);
		} finally {
			await world.dispose();
		}
	});

	it('marks borrowed batches, excludes unvisited pages, and preserves independent system checkpoints', async () => {
		const Position = component({ x: f32 });
		const shape = prefab().with(Position);
		const changed = shape.query().withChanged(Position).select(read(Position));
		const counts = [0, 0];
		let borrow = false;
		const writer = shape.select(write(Position)).system((pages) => {
			if (borrow) {
				pages[Symbol.iterator]().next();
			}
		});
		const observe = changed.system((pages) => {
			for (const [count] of pages) {
				counts[0] += count;
			}
		}).after(writer);
		const other = changed.system((pages) => {
			pages.each(() => counts[1]++);
		}).after(writer);
		const world = await createWorld()
			.registerComponent(Position)
			.registerSystem(writer)
			.registerSystem(observe)
			.registerSystem(other)
			.build();

		try {
			const first = world.registry.createEntity(shape);
			const pageCapacity = world.registry.getEntityTable(first)!.pageCapacity;
			world.registry.createEntity(pageCapacity, shape);
			await world.tick();
			expect(counts).toEqual([pageCapacity + 1, pageCapacity + 1]);
			await world.tick();
			expect(counts).toEqual([pageCapacity + 1, pageCapacity + 1]);

			world.systems.pause(other);
			borrow = true;
			await world.tick();
			expect(counts).toEqual([2 * pageCapacity + 1, pageCapacity + 1]);
			borrow = false;
			world.systems.resume(other);
			await world.tick();
			expect(counts).toEqual([2 * pageCapacity + 1, 2 * pageCapacity + 1]);
		} finally {
			await world.dispose();
		}
	});

	it('retains column inference for required and optional watched components', () => {
		const Position = component({ x: f32 });
		const Velocity = component({ speed: f32 });
		const shape = prefab().with(Position);
		const required = shape.query().withChanged(Position).select(read(Position));
		const watchOnly = shape.query().withChanged(Position).select(Entity);
		expect(watchOnly.conflictsWith(shape.select(write(Position)))).toBe(true);
		const alternative = QueryBuilder.withAnyChanged(Position, Velocity).select(read(Velocity));

		required.system((pages) => {
			for (const [, position] of pages) {
				expectTypeOf(position.x).toEqualTypeOf<{ readonly [index: number]: number }>();
			}
		});
		alternative.system((pages) => {
			for (const [, velocity] of pages) {
				expectTypeOf(velocity).toEqualTypeOf<{ speed: { readonly [index: number]: number } } | undefined>();
			}
		});
		expect(shape.query()).not.toBe(shape.query());
		expect(shape.query().filter.all.has(Position)).toBe(true);
		expect(() => shape.query().without(Position)).toThrow(/constraints conflict/);
		expect(() => query().withAnyChanged(Position).without(Position)).toThrow(/constraints conflict/);
		// @ts-expect-error Tags have membership but no data revision to watch.
		expect(() => query().withChanged(tag())).toThrow(/require data components/);
	});

	it('keeps the three change conditions independent when deriving a builder', async () => {
		const Position = component({ x: f32 });
		const Velocity = component({ speed: f32 });
		const Appearance = component({ color: f32 });
		const Visible = tag();
		const base = query().withChanged(Position);
		const combined = base.withAnyChanged(Velocity).withoutChanged(Appearance).with(Visible);
		const world = await createWorld()
			.registerComponent(Position)
			.registerComponent(Velocity)
			.registerComponent(Appearance)
			.registerComponent(Visible)
			.build();

		try {
			const { registry } = world;
			const entity = registry.createEntity([Position, Velocity, Appearance, Visible]);
			const baseResult = base.select(Entity).resolve(world);
			const combinedResult = combined.select(Entity).resolve(world);
			const countRows = (result: typeof baseResult | typeof combinedResult): number => {
				let rows = 0;
				result.each(() => rows++);
				return rows;
			};

			expect(countRows(baseResult)).toBe(1);
			expect(countRows(combinedResult)).toBe(0);

			registry.setComponent(entity, Position, { x: 1 });
			expect(countRows(baseResult)).toBe(1);
			expect(countRows(combinedResult)).toBe(0);

			registry.setComponent(entity, Position, { x: 2 });
			registry.setComponent(entity, Velocity, { speed: 1 });
			expect(countRows(combinedResult)).toBe(1);

			registry.setComponent(entity, Position, { x: 3 });
			registry.setComponent(entity, Velocity, { speed: 2 });
			registry.setComponent(entity, Appearance, { color: 1 });
			expect(countRows(combinedResult)).toBe(0);
		} finally {
			await world.dispose();
		}
	});
});
