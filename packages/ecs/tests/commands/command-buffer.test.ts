import { describe, expect, it } from 'vitest';

import { f32, string8, u64 } from '@dark-star/schema';
import {
	ComponentRegistry,
	ENTITY_INDEX_SLOTS_PER_PAGE,
	Registry,
	prefab,
	component,
	createPair,
	getIndex,
	relationship,
	singleton,
	tag
} from '@dark-star/entities';

import { CommandStream } from '../../src/commands/command-stream';
import { MainCommandBuffer, WorkerCommandBuffer } from '../../src/commands/command-buffer';

const findFirstEntityWith = (registry: Registry, componentType: any): bigint | null => {
	const componentId = registry.getComponentId(componentType);
	const tables = registry.getTablesForComponent(componentId);
	if (!tables) {
		return null;
	}

	for (const tableId of tables.keys()) {
		const table = registry.getTable(tableId);
		if (!table) {
			continue;
		}

		for (let pageIndex = 0; pageIndex < table.pages.length; pageIndex++) {
			const page = table.pages[pageIndex];
			if (!page || page.count === 0) {
				continue;
			}

			return page.entities[0] ?? null;
		}
	}

	return null;
};

describe('Command buffers', () => {
	it('replaces exclusive links on existing and newly spawned entities at commit', () => {
		using registry = new Registry();
		const DockedTo = relationship({ port: f32 }).exclusive().pageCapacity(2);
		const Cargo = component({ count: f32 });
		registry.registerComponent(DockedTo);
		registry.registerComponent(Cargo);
		const first = registry.createEntity();
		const second = registry.createEntity();
		const ship = registry.createEntity([DockedTo(first)]);
		const commands = new MainCommandBuffer(registry);
		commands.attach(ship, DockedTo(second), { port: 7 });

		const spawned = commands.spawn([DockedTo(first), Cargo], (dock, cargo) => {
			dock.port = 5;
			cargo.count = 12;
		});
		commands.attach(spawned, DockedTo(second), { port: 8 });
		expect(registry.hasComponent(ship, DockedTo(first))).toBe(true);
		commands.apply();

		const other = findFirstEntityWith(registry, Cargo)!;
		expect(registry.hasComponent(ship, DockedTo(first))).toBe(false);
		expect(registry.getComponent(ship, DockedTo(second))?.port).toBe(7);
		expect(registry.hasComponent(other, DockedTo(first))).toBe(false);
		expect(registry.getComponent(other, DockedTo(second))?.port).toBe(8);
		expect(registry.getComponent(other, Cargo)?.count).toBe(12);
	});

	it('rejects a cycle formed during one commit even on cached table transitions', () => {
		using registry = new Registry();
		const ChildOf = relationship().exclusive().acyclic();
		registry.registerComponent(ChildOf);
		const a = registry.createEntity();
		const b = registry.createEntity();
		const c = registry.createEntity();
		const commands = new MainCommandBuffer(registry);
		for (const target of [a, b, c]) {
			registry.tableWith(registry.getEntityTable(a)!, registry.resolveComponentId(ChildOf(target)));
		}

		commands.attach(a, ChildOf(b));
		commands.attach(b, ChildOf(c));
		commands.attach(c, ChildOf(a));
		expect(() => commands.apply()).toThrow('cycle');
		expect(registry.hasComponent(c, ChildOf(a))).toBe(false);
		expect(registry.hasComponent(a, ChildOf(b))).toBe(true);
		expect(registry.hasComponent(b, ChildOf(c))).toBe(true);
		commands.detach(a, ChildOf(b));
		commands.attach(c, ChildOf(a));
		commands.apply();
		expect(registry.hasComponent(c, ChildOf(a))).toBe(true);
	});

	it('applies worker links on the main registry across compact pages', () => {
		using registry = new Registry({ useSharedBuffer: true });
		const Link = relationship({ weight: f32 }).exclusive().acyclic().pageCapacity(2);
		const components = new ComponentRegistry();
		components.register(Link, registry.registerComponent(Link));
		const main = new MainCommandBuffer(registry);
		const worker = new WorkerCommandBuffer(components);
		const first = registry.createEntity();
		const second = registry.createEntity();
		worker.spawn(7, [Link(first)], (link, index) => {
			link.weight = index + 1;
		});
		main.ingest(worker.drain());
		main.apply();

		const id = findFirstEntityWith(registry, Link(first))!;
		const table = registry.getEntityTable(id)!;
		expect(table.pages.map(page => page.count)).toEqual([2, 2, 2, 1]);
		expect(registry.getComponent(table.pages[3].entities[0], Link(first))?.weight).toBe(7);
		worker.attach(id, Link(second), { weight: 99 });
		main.ingest(worker.drain());
		main.apply();
		expect(registry.hasComponent(id, Link(first))).toBe(false);
		expect(registry.getComponent(id, Link(second))?.weight).toBe(99);

		worker.detach(id, Link(second));
		main.ingest(worker.drain());
		main.apply();
		expect(registry.hasComponent(id, Link(second))).toBe(false);
	});

	it('preserves component targets and rejects stale worker targets after index reuse', () => {
		using registry = new Registry();
		const Link = relationship().exclusive();
		const Cost = component({ value: f32 });
		const components = new ComponentRegistry();
		components.register(Link, registry.registerComponent(Link));
		components.register(Cost, registry.registerComponent(Cost));
		const main = new MainCommandBuffer(registry);
		const worker = new WorkerCommandBuffer(components);
		const source = registry.createEntity();
		const target = registry.createEntity();
		worker.attach(source, Link(Cost), { value: 9 });
		main.ingest(worker.drain());
		main.apply();
		expect(registry.getComponent(source, Link(Cost))?.value).toBe(9);

		worker.attach(source, Link(target));
		const packet = worker.drain();
		registry.destroyEntity(target);
		const replacement = registry.createEntity();
		expect(getIndex(replacement)).toBe(getIndex(target));
		expect(() => main.ingest(packet)).toThrow('Component not registered');
		expect(main.length).toBe(0);
		expect(registry.hasComponent(source, Link(replacement))).toBe(false);
		expect(registry.getComponent(source, Link(Cost))?.value).toBe(9);
	});

	it('skips invalidated worker links on cached moves and edited spawns', () => {
		using registry = new Registry();
		const Link = relationship();
		const Marker = tag();
		const components = new ComponentRegistry();
		components.register(Link, registry.registerComponent(Link));
		components.register(Marker, registry.registerComponent(Marker));
		const main = new MainCommandBuffer(registry);
		const worker = new WorkerCommandBuffer(components);
		const target = registry.createEntity();
		const sources = Array.from({ length: 16 }, () => registry.createEntity());
		const link = Link(target);
		const pairId = registry.resolveComponentId(link);
		registry.tableWith(registry.getEntityTable(sources[0])!, pairId);

		main.destroy(target);
		for (const source of sources) {
			worker.attach(source, link);
		}
		const spawn = worker.spawn([Marker]);
		worker.attach(spawn, link);
		main.ingest(worker.drain());
		main.apply();

		const spawned = findFirstEntityWith(registry, Marker)!;
		expect(spawned).not.toBeNull();
		expect(registry.hasComponent(spawned, pairId)).toBe(false);
		for (const source of sources) {
			expect(registry.hasComponent(source, pairId)).toBe(false);
		}
	});

	it('retains the worker target generation between ingest and commit', () => {
		using registry = new Registry();
		const Link = relationship();
		const components = new ComponentRegistry();
		components.register(Link, registry.registerComponent(Link));
		const main = new MainCommandBuffer(registry);
		const worker = new WorkerCommandBuffer(components);
		const source = registry.createEntity();
		const target = registry.createEntity();
		worker.attach(source, Link(target));
		main.ingest(worker.drain());

		registry.destroyEntity(target);
		const replacement = registry.createEntity();
		expect(getIndex(replacement)).toBe(getIndex(target));
		expect(() => main.apply()).toThrow('Component not registered');
		expect(registry.hasComponent(source, Link(replacement))).toBe(false);
		expect(main.length).toBe(0);
		main.attach(source, Link(replacement));
		main.apply();
		expect(registry.hasComponent(source, Link(replacement))).toBe(true);
	});

	it('tracks packed pair IDs for cleanup on both sides of a destruction', () => {
		using registry = new Registry();
		const Link = relationship();
		const relation = registry.registerComponent(Link);
		const target = registry.createEntity();
		const pair = createPair(relation, target);
		const before = registry.createEntity();
		const after = registry.createEntity();
		const commands = new MainCommandBuffer(registry);
		commands.attach(before, pair);
		commands.destroy(target);
		commands.attach(after, pair);
		commands.apply();

		expect(registry.hasComponent(before, pair)).toBe(false);
		expect(registry.hasComponent(after, pair)).toBe(false);
	});

	it('keeps spawn payloads aligned when an initial link expires before the edited spawn is placed', () => {
		using registry = new Registry();
		const Link = relationship({ weight: f32 });
		const Score = component({ value: f32 });
		const Flag = tag();
		registry.registerComponent(Link);
		registry.registerComponent(Score);
		registry.registerComponent(Flag);
		const target = registry.createEntity();
		const commands = new MainCommandBuffer(registry);
		commands.destroy(target);
		const child = commands.spawn([Link(target), Score], (link, score) => {
			link.weight = 10;
			score.value = 42;
		});
		commands.attach(child, Flag);
		commands.apply();

		const id = findFirstEntityWith(registry, Flag)!;
		const replacement = registry.createEntity();
		expect(getIndex(replacement)).toBe(getIndex(target));
		expect(registry.hasComponent(id, Link(replacement))).toBe(false);
		expect(registry.getComponent(id, Score)?.value).toBe(42);
	});

	it('validates a cached page move before copying any rows into a smaller page', () => {
		using registry = new Registry();
		const Parent = relationship().acyclic().pageCapacity(2);
		registry.registerComponent(Parent);
		const ids = Array.from({ length: 8 }, () => registry.createEntity());
		const target = ids[5];
		const pair = Parent(target);
		const table = registry.tableWith(registry.getEntityTable(target)!, registry.resolveComponentId(pair));
		const commands = new MainCommandBuffer(registry);
		for (const id of ids) {
			commands.attach(id, pair);
		}
		expect(() => commands.apply()).toThrow('acyclic');
		expect(table.pages).toHaveLength(0);
		for (const id of ids) {
			expect(registry.hasComponent(id, pair)).toBe(false);
			if (id !== target) {
				commands.attach(id, pair);
			}
		}
		commands.apply();
		expect(table.pages.map(page => page.count)).toEqual([2, 2, 2, 1]);
	});

	it('stages typed values and resolves subsequent edits on initialized spawns', () => {
		const registry = new Registry();
		const Position = component({ x: f32, y: f32 });
		const Name = component({ value: string8(12) }).asAoS();
		const Marker = tag();
		for (const type of [Position, Marker, Name]) {
			registry.registerComponent(type);
		}

		const commands = new MainCommandBuffer(registry);
		const shape = prefab().with(Position).with(Marker).with(Name);
		const id = commands.spawn(shape, [Position, Name], (position, name) => {
			position.x = 9;
			name.value = 'staged';
		});
		const removed = commands.spawn(shape, [Position, Name], (position, name) => {
			position.x = 99;
			name.value = 'removed';
		});
		expect(commands.length).toBe(1);
		expect(findFirstEntityWith(registry, Position)).toBeNull();

		commands.detach(id, Marker);
		commands.attach(id, Name, { value: 'edited' });
		commands.destroy(removed);
		commands.spawn(2, [Position, Marker], (position, i) => {
			position.y = i + 1;
		});
		commands.apply();

		const edited = findFirstEntityWith(registry, Name)!;
		expect(registry.hasComponent(edited, Marker)).toBe(false);
		expect(registry.getComponent(edited, Position)).toMatchObject({ x: 9, y: 0 });
		expect(registry.getComponent(edited, Name)?.value).toBe('edited');
		const marked = findFirstEntityWith(registry, Marker)!;
		const page = registry.getEntityTable(marked)!.pages[0];
		expect(page.count).toBe(2);
		expect(Array.from(page.entities.subarray(0, 2), id => registry.getComponent(id, Position)?.y)).toEqual([1, 2]);
	});

	it('preserves worker batches and their temporary IDs across packets', () => {
		const registry = new Registry();
		const Position = component({ x: f32, y: f32 });
		const Marker = tag();
		const components = new ComponentRegistry();
		for (const type of [Position, Marker]) {
			components.register(type, registry.registerComponent(type));
		}

		const local = new MainCommandBuffer(registry);
		const worker = new WorkerCommandBuffer(components);
		const shape = prefab().with(Marker).with(Position);
		local.spawn([Position], value => { value.x = -1; });
		worker.spawn(2_100, shape, [Position], (value, i) => {
			value.x = i;
			value.y = 7;
		});
		const packet = worker.drain(true);
		expect(new DataView(packet[0]).getInt32(0, true)).toBe(1);
		expect(() => local.ingest([packet[0].slice(0, -1)])).toThrow('Worker spawn data is truncated');
		local.ingest(packet);
		new Uint8Array(packet[0]).fill(0);

		const id = worker.spawn(shape, [Position], value => { value.x = -2; });
		worker.detach(id, Marker);
		local.ingest(worker.drain(true));
		local.apply();

		const marked = findFirstEntityWith(registry, Marker)!;
		const table = registry.getEntityTable(marked)!;
		expect(table.pages.length).toBeGreaterThan(1);
		let i = 0;
		for (const page of table.pages) {
			for (let row = 0; row < page.count; row++) {
				expect(registry.getComponent(page.entities[row], Position)).toMatchObject({ x: i++, y: 7 });
			}
		}
		expect(i).toBe(2_100);
		const other = registry.getEntityTable(findFirstEntityWith(registry, Position)!)!;
		expect(other.pages[0].count).toBe(2);
		expect(registry.getComponent(other.pages[0].entities[1], Position)?.x).toBe(-2);
	});

	it('resolves worker spawn pairs through the registry', () => {
		const registry = new Registry();
		const Relation = relationship({ value: f32 });
		const components = new ComponentRegistry();
		components.register(Relation, registry.registerComponent(Relation));
		const target = registry.createEntity();
		const pair = Relation(target);
		const worker = new WorkerCommandBuffer(components);
		const main = new MainCommandBuffer(registry);
		worker.spawn([pair], relation => { relation.value = 17; });
		main.ingest(worker.drain());
		main.apply();

		const pairId = registry.resolveComponentId(pair);
		const tableId = registry.getTablesForComponent(pairId)!.keys().next().value!;
		const id = registry.getTable(tableId)!.pages[0].entities[0];
		expect(registry.getComponent(id, pair)?.value).toBe(17);
		registry.destroyEntity(target);
		expect(registry.hasComponent(id, pairId)).toBe(false);
	});

	it.each(['local', 'worker'])('copies mixed %s spawn columns across partially filled pages', (source) => {
		const registry = new Registry();
		const Trail = component({ name: string8(6), owner: u64 });
		const Position = component({ x: f32, y: f32 }).asAoS();
		const Marker = tag();
		const components = new ComponentRegistry();
		for (const type of [Trail, Marker, Position]) {
			components.register(type, registry.registerComponent(type));
		}

		const shape = prefab().with(Trail).with(Marker).with(Position);
		const seed = registry.createEntity(shape);
		const table = registry.getEntityTable(seed)!;
		const size = table.pageCapacity + 5;
		const main = new MainCommandBuffer(registry);
		const worker = source === 'worker' ? new WorkerCommandBuffer(components) : undefined;
		const commands = worker ?? main;

		commands.spawn(2, shape, [Trail, Position], (trail, position, index) => {
			trail.name = 'first';
			trail.owner = 41n + BigInt(index);
			position.x = index + 1;
		});
		commands.spawn(size, shape, [Trail, Position], (trail, position, index) => {
			trail.name = 'long-name';
			trail.owner = 100n + BigInt(index);
			position.x = index + 3;
			position.y = -index;
		});
		if (worker) {
			main.ingest(worker.drain());
		}
		main.apply();

		let index = 0;
		for (const page of table.pages) {
			for (let row = 0; row < page.count; row++) {
				const id = page.entities[row];
				if (id === seed) {
					continue;
				}
				const first = index < 2;
				expect(registry.getComponent(id, Trail)).toMatchObject({
					name: first ? 'first' : 'long-n',
					owner: first ? 41n + BigInt(index) : 98n + BigInt(index)
				});
				expect(registry.getComponent(id, Position)).toMatchObject({
					x: index + 1,
					y: first ? 0 : -(index - 2)
				});
				index++;
			}
		}
		expect(index).toBe(size + 2);
	});

	it('retains completed rows after a bulk initializer fails and reuses staged memory safely', () => {
		const registry = new Registry();
		const Position = component({ x: f32, y: f32 });
		registry.registerComponent(Position);
		const commands = new MainCommandBuffer(registry);
		const shape = prefab().with(Position);

		expect(() => commands.spawn(3, shape, [Position], (position, i) => {
			position.x = i;
			position.y = 8;
			if (i === 1) {
				throw new Error('initializer failed');
			}
		})).toThrow('initializer failed');
		commands.spawn(shape, [Position], position => { position.x = 4; });
		commands.apply();

		const id = findFirstEntityWith(registry, Position)!;
		const page = registry.getEntityTable(id)!.pages[0];
		expect(page.count).toBe(2);
		expect(registry.getComponent(page.entities[0], Position)).toMatchObject({ x: 0, y: 8 });
		expect(registry.getComponent(page.entities[1], Position)).toMatchObject({ x: 4, y: 0 });
	});

	it.each([false, true])('commits across an entity index page boundary with observer failure=%s', (fail) => {
		using registry = new Registry();
		const Position = component({ x: f32, y: f32 });
		registry.registerComponent(Position);
		const seed = registry.createEntity([Position], (position) => {
			position.x = -1;
		});
		const table = registry.getEntityTable(seed)!;
		const boundary = ENTITY_INDEX_SLOTS_PER_PAGE;
		registry.createEntity(boundary - getIndex(seed) - 3, []);

		const publishedRows = () => table.pages.flatMap(({ entities, count }) => Array.from(entities.subarray(0, count)))
			.filter((id) => registry.exists(id));
		const inspectPage = () => {
			const prefix = publishedRows();
			expect(prefix.map(getIndex)).toEqual([getIndex(seed), boundary - 2, boundary - 1]);
			expect(prefix.map((id) => registry.getComponent(id, Position)?.x)).toEqual([-1, 10, 11]);
			if (fail) {
				throw new Error('index page observer failed');
			}
		};
		registry.onEntityIndexPageCreated.subscribe(inspectPage);

		const commands = new MainCommandBuffer(registry);
		commands.spawn(4, [Position], (position, index) => {
			position.x = index + 10;
			position.y = 5;
		});

		if (fail) {
			expect(() => commands.apply()).toThrow('index page observer failed');
		} else {
			commands.apply();
		}
		registry.onEntityIndexPageCreated.unsubscribe(inspectPage);
		expect(commands.length).toBe(0);

		const ids = publishedRows();
		expect(ids.map(getIndex)).toEqual(fail
			? [getIndex(seed), boundary - 2, boundary - 1]
			: [getIndex(seed), boundary - 2, boundary - 1, boundary, boundary + 1]);
		expect(table.pages.reduce((count, page) => count + page.count, 0)).toBe(ids.length);
		expect(ids.slice(1).map((id) => registry.getComponent(id, Position)?.x)).toEqual(fail ? [10, 11] : [10, 11, 12, 13]);

		commands.spawn([Position]);
		commands.apply();
		const recovered = publishedRows().at(-1)!;
		expect(getIndex(recovered)).toBe(fail ? boundary : boundary + 2);
		expect(registry.getComponent(recovered, Position)).toMatchObject({ x: 0, y: 0 });
	});

	it('flush applies spawn, attach, detach, and destroy', () => {
		const registry = new Registry();
		const Position = component({ x: f32 });
		registry.registerComponent(Position);

		const stream = new CommandStream();
		const temp = stream.spawn();
		stream.attach(temp, Position, { x: 5 });
		stream.flush(registry);

		const spawned = findFirstEntityWith(registry, Position);
		expect(spawned).not.toBeNull();
		const data = registry.getComponent(spawned!, Position);
		expect(data?.x).toBe(5);

		const existing = registry.createEntity([Position]);
		registry.setComponent(existing, Position, { x: 10 });
		const streamDetach = new CommandStream();
		streamDetach.detach(existing, Position);
		streamDetach.flush(registry);
		expect(registry.hasComponent(existing, Position)).toBe(false);

		const victim = registry.createEntity([Position]);
		registry.setComponent(victim, Position, { x: 12 });
		const streamDestroy = new CommandStream();
		streamDestroy.attach(victim, Position, { x: 14 });
		streamDestroy.destroy(victim);
		streamDestroy.flush(registry);
		expect(registry.exists(victim)).toBe(false);

		const another = registry.createEntity();
		const streamAttachDetach = new CommandStream();
		streamAttachDetach.attach(another, Position, { x: 6 });
		streamAttachDetach.detach(another, Position);
		streamAttachDetach.flush(registry);
		expect(registry.hasComponent(another, Position)).toBe(false);
	});

	it('asserts on unregistered components during flush', () => {
		const registry = new Registry();
		const Position = component({ x: f32 });
		const entity = registry.createEntity();
		const stream = new CommandStream();
		stream.attach(entity, Position, { x: 1 });
		expect(() => stream.flush(registry)).toThrowError();
	});

	it('applies multiple edits through one transition to the final table', () => {
		const registry = new Registry();
		const Position = component({ x: f32, y: f32 });
		const Added = component({ value: f32 });
		const Removed = tag();
		const Marker = tag();
		for (const descriptor of [Position, Added, Removed, Marker]) {
			registry.registerComponent(descriptor);
		}

		const entity = registry.createEntity([Position, Removed]);
		const neighbor = registry.createEntity([Position, Removed]);
		registry.setComponent(entity, Position, { x: 1, y: 2 });
		registry.setComponent(neighbor, Position, { x: 8, y: 9 });
		const created: number[] = [];
		registry.onTableCreated.subscribe(table => created.push(table.id));

		const commands = new MainCommandBuffer(registry);
		commands.detach(entity, Removed);
		commands.attach(entity, Added, { value: 3 });
		commands.attach(entity, Position, { x: 4 });
		commands.attach(entity, Marker);
		commands.apply();

		expect(created).toEqual([registry.getEntityTableId(entity)]);
		expect(registry.getComponent(entity, Position)).toMatchObject({ x: 4, y: 2 });
		expect(registry.getComponent(entity, Added)?.value).toBe(3);
		expect(registry.hasComponent(entity, Marker)).toBe(true);
		expect(registry.hasComponent(entity, Removed)).toBe(false);
		expect(registry.getComponent(neighbor, Position)).toMatchObject({ x: 8, y: 9 });
		expect(registry.hasComponent(neighbor, Removed)).toBe(true);
	});

	it('places a deferred spawn directly into its final table', () => {
		const registry = new Registry();
		const Position = component({ x: f32 });
		const Marker = tag();
		const Removed = tag();
		registry.registerComponent(Position);
		registry.registerComponent(Marker);
		registry.registerComponent(Removed);

		const createdPages: number[] = [];
		registry.onTablePageCreated.subscribe(([tableId]) => createdPages.push(tableId));

		const commands = new MainCommandBuffer(registry);
		const temp = commands.spawn();
		commands.attach(temp, Position, { x: 5 });
		commands.attach(temp, Marker);
		commands.attach(temp, Removed);
		commands.detach(temp, Removed);
		commands.apply();

		const entity = findFirstEntityWith(registry, Position)!;
		expect(createdPages).toEqual([registry.getEntityTableId(entity)]);
		expect(registry.getComponent(entity, Position)?.x).toBe(5);
		expect(registry.hasComponent(entity, Marker)).toBe(true);
		expect(registry.hasComponent(entity, Removed)).toBe(false);
	});

	it('places consecutive spawns across pages and resolves interleaved shapes in command order', () => {
		const registry = new Registry();
		const Position = component({ x: f32 });
		const First = tag();
		const Second = tag();
		for (const descriptor of [Position, First, Second]) {
			registry.registerComponent(descriptor);
		}

		const resident = registry.createEntity([Position, First]);
		const first = registry.getEntityTable(resident)!;
		const commands = new MainCommandBuffer(registry);
		for (let i = 1; i <= first.pageCapacity + 1; i++) {
			const temp = commands.spawn();
			commands.attach(temp, First);
			commands.attach(temp, Position, { x: i });
		}

		const other = commands.spawn();
		commands.attach(other, Position, { x: -1 });
		commands.attach(other, Second);
		const last = commands.spawn();
		commands.attach(last, Position, { x: first.pageCapacity + 2 });
		commands.attach(last, First);
		commands.apply();

		expect(first.pages).toHaveLength(2);
		let expected = 0;
		for (const page of first.pages) {
			for (let row = 0; row < page.count; row++) {
				expect(registry.getComponent(page.entities[row], Position)?.x).toBe(expected++);
			}
		}
		expect(expected).toBe(first.pageCapacity + 3);
		const second = findFirstEntityWith(registry, Second)!;
		expect(registry.getComponent(second, Position)?.x).toBe(-1);
	});

	it('keeps moves consistent across destination page allocations', () => {
		const registry = new Registry();
		const Position = component({ x: f32, y: f32 });
		const Name = component({ value: string8(64) });
		const markerId = registry.registerComponent(Name);
		registry.registerComponent(Position);

		const first = registry.createEntity([Position]);
		const source = registry.getEntityTable(first)!;
		const destination = registry.tableWith(source, markerId);
		const ids = [first];
		for (let i = 1; i < source.pageCapacity; i++) {
			ids.push(registry.createEntity([Position]));
		}

		registry.onTablePageCreated.subscribe(([tableId]) => {
			if (tableId === destination.id) {
				let count = source.pages[0].count;
				for (const page of destination.pages) {
					count += page.count;
				}
				expect(count).toBe(ids.length);
			}
		});

		const commands = new MainCommandBuffer(registry);
		for (let i = 0; i < ids.length; i++) {
			registry.setComponent(ids[i], Position, { x: i, y: -i });
			if (i % 5 !== 0) {
				commands.attach(ids[i], Name);
			}
		}

		commands.apply();
		expect(destination.pages.length).toBeGreaterThan(1);
		expect(source.pages[0].count).toBe(Math.ceil(ids.length / 5));
		for (let i = 0; i < ids.length; i++) {
			expect(registry.getEntityTable(ids[i])).toBe(i % 5 === 0 ? source : destination);
			expect(registry.getComponent(ids[i], Position)).toMatchObject({ x: i, y: -i });
		}
	});

	it('applies attachment payloads before moving the next entity', () => {
		const registry = new Registry();
		const Position = component({ x: f32 });
		const Added = component({ value: f32 });
		registry.registerComponent(Position);
		const addedId = registry.registerComponent(Added);
		const first = registry.createEntity([Position]);
		const second = registry.createEntity([Position]);
		registry.tableWith(registry.getEntityTable(first)!, addedId);

		const commands = new MainCommandBuffer(registry);
		commands.attach(first, Added, {
			get value() {
				return registry.hasComponent(second, Added) ? 2 : 1;
			}
		});
		commands.attach(second, Added, { value: 3 });
		commands.apply();

		expect(registry.getComponent(first, Added)?.value).toBe(1);
		expect(registry.getComponent(second, Added)?.value).toBe(3);
	});

	it('updates a queued sparse move when its row is swapped into a hole', () => {
		const registry = new Registry();
		const Position = component({ x: f32 });
		const Marker = tag();
		const markerId = registry.registerComponent(Marker);
		registry.registerComponent(Position);

		const ids = Array.from({ length: 8 }, () => registry.createEntity([Position]));
		const destination = registry.tableWith(registry.getEntityTable(ids[0])!, markerId);
		for (const [i, id] of ids.entries()) {
			registry.setComponent(id, Position, { x: i });
		}

		const commands = new MainCommandBuffer(registry);
		commands.attach(ids[0], Marker);
		commands.attach(ids[7], Marker);
		commands.apply();

		expect(registry.getEntityTable(ids[0])).toBe(destination);
		expect(registry.getEntityTable(ids[7])).toBe(destination);
		for (const [i, id] of ids.entries()) {
			expect(registry.getComponent(id, Position)?.x).toBe(i);
		}
	});

	it.each(['move', 'replace'] as const)('rechecks a queued target after a page observer can %s it', (operation) => {
		using registry = new Registry();
		const Position = component({ x: f32 });
		const First = tag();
		const Second = component({ value: f32 });
		const Observed = tag();
		const firstId = registry.registerComponent(First);
		const secondId = registry.registerComponent(Second);
		registry.registerComponent(Position);
		registry.registerComponent(Observed);
		const first = registry.createEntity([Position], (data) => {
			data.x = 1;
		});
		const target = registry.createEntity([Position], (data) => {
			data.x = 2;
		});
		const source = registry.getEntityTable(first)!;
		const firstDestination = registry.tableWith(source, firstId);
		registry.tableWith(source, secondId);

		let replacement = target;
		registry.onTablePageCreated.subscribe(([tableId]) => {
			if (tableId === firstDestination.id) {
				if (operation === 'move') {
					registry.attachComponent(target, Observed);
				} else {
					registry.destroyEntity(target);
					replacement = registry.createEntity([Position], (data) => {
						data.x = 3;
					});
				}
			}
		});

		const commands = new MainCommandBuffer(registry);
		commands.attach(first, First);
		commands.attach(target, Second, { value: 7 });
		commands.apply();

		expect(registry.getEntityTable(first)).toBe(firstDestination);
		expect(registry.getComponent(first, Position)?.x).toBe(1);
		if (operation === 'move') {
			expect(registry.hasComponent(target, Observed)).toBe(true);
			expect(registry.getComponent(target, Position)?.x).toBe(2);
			expect(registry.getComponent(target, Second)?.value).toBe(7);
		} else {
			expect(registry.exists(target)).toBe(false);
			expect(getIndex(replacement)).toBe(getIndex(target));
			expect(registry.getComponent(replacement, Position)?.x).toBe(3);
			expect(registry.hasComponent(replacement, Second)).toBe(false);
		}
	});

	it('reuses a page after dense destruction and clears reused component data', () => {
		const registry = new Registry();
		const Data = component({ name: string8(16), x: f32 });
		registry.registerComponent(Data);
		const ids = Array.from({ length: 8 }, () => registry.createEntity([Data]));
		const table = registry.getEntityTable(ids[0])!;
		const page = table.pages[0];
		for (let i = 0; i < ids.length; i++) {
			registry.setComponent(ids[i], Data, { name: 'expired', x: i + 1 });
		}

		const commands = new MainCommandBuffer(registry);
		for (const id of ids) {
			commands.destroy(id);
		}
		commands.apply();

		expect(page.count).toBe(0);
		expect(ids.every(id => !registry.exists(id))).toBe(true);
		const fresh = registry.createEntity([Data]);
		expect(table.pages).toEqual([page]);
		expect(page.entities[0]).toBe(fresh);
		expect(registry.getComponent(fresh, Data)).toMatchObject({ name: '', x: 0 });
	});

	it('compacts interleaved destruction once per page and preserves ID reuse order', () => {
		const registry = new Registry();
		const Position = component({ x: f32 });
		const Marker = tag();
		const Notice = tag();
		registry.registerComponent(Position);
		registry.registerComponent(Marker);
		const noticeId = registry.registerComponent(Notice);

		const tables = [[Position], [Position, Marker]].map(shape => {
			const table = registry.getEntityTable(registry.createEntity(shape))!;
			registry.createEntity(table.pageCapacity - 1, shape);
			return table;
		});
		const versions = tables.map(table => table.occupancyVersion);
		const witness = registry.createEntity();
		const victims: bigint[] = [];
		const survivors = new Map<bigint, number>();
		const commands = new MainCommandBuffer(registry);
		for (let row = 0; row < tables[0].pageCapacity; row++) {
			for (const table of tables) {
				const id = table.pages[0].entities[row];
				if (row % 3 === 0) {
					registry.setComponent(id, Position, { x: row + 1 });
					survivors.set(id, row + 1);
				} else {
					victims.push(id);
					commands.destroy(id);
				}
			}
		}

		let observed = false;
		registry.onTableCreated.subscribe(table => {
			if (table.type.includes(noticeId)) {
				observed = true;
				expect(victims.every(id => !registry.exists(id))).toBe(true);
			}
		});
		commands.attach(witness, Notice);
		commands.apply();

		expect(observed).toBe(true);
		expect(tables.map(table => table.occupancyVersion)).toEqual(versions.map(version => version + 1));
		expect(tables[0].pages[0].count + tables[1].pages[0].count).toBe(survivors.size);
		for (const [id, x] of survivors) {
			expect(registry.getComponent(id, Position)?.x).toBe(x);
		}
		expect(getIndex(registry.createEntity())).toBe(getIndex(victims.at(-1)!));
		expect(getIndex(registry.createEntity())).toBe(getIndex(victims.at(-2)!));
	});

	it.each([2, 1_200])('commits %i earlier removals before destroying a relationship target', count => {
		const registry = new Registry();
		const Rel = relationship({ value: f32 });
		const Position = component({ x: f32 });
		registry.registerComponent(Rel);
		registry.registerComponent(Position);

		const table = registry.getEntityTable(registry.createEntity([Position]))!;
		registry.createEntity(count - 1, [Position]);
		const earlier = table.pages.flatMap(page => Array.from(page.entities.subarray(0, page.count)));
		const target = registry.createEntity([Position]);
		const pair = registry.resolveComponentId(Rel(target));
		const owner = registry.createEntity([Position, pair]);
		const later = registry.createEntity([Position, pair]);
		registry.setComponent(owner, Position, { x: 9 });

		const commands = new MainCommandBuffer(registry);
		for (const id of earlier) {
			commands.destroy(id);
		}
		commands.destroy(target);
		commands.destroy(later);
		commands.apply();

		expect([...earlier, target, later].every(id => !registry.exists(id))).toBe(true);
		expect(registry.hasComponent(owner, pair)).toBe(false);
		expect(registry.getComponent(owner, Position)?.x).toBe(9);
	});

	it('enforces singleton targets for deferred edits and spawns', () => {
		const registry = new Registry();
		const Config = singleton({ value: f32 });
		const configId = registry.registerComponent(Config);
		const entity = registry.createEntity();
		const commands = new MainCommandBuffer(registry);
		commands.attach(entity, Config, { value: 3 });

		expect(() => commands.apply()).toThrow('Singleton components can only be added to themselves');
		expect(registry.hasComponent(entity, Config)).toBe(false);

		commands.attach(commands.spawn(), Config);
		expect(() => commands.apply()).toThrow('Singleton components can only be added to themselves');

		commands.attach(configId, Config, { value: 5 });
		commands.apply();
		expect(registry.getComponent(configId, Config)?.value).toBe(5);
	});

	it('round-trips worker buffers into main commands', () => {
		const registry = new Registry();
		const Position = component({ x: f32 });
		const positionId = registry.registerComponent(Position);

		const components = new ComponentRegistry();
		components.register(Position, positionId);

		const workerBuffer = new WorkerCommandBuffer(components);
		const temp = workerBuffer.spawn();
		workerBuffer.attach(temp, Position, { x: 7 });
		const buffers = workerBuffer.drain();
		expect(workerBuffer.length).toBe(0);

		const mainBuffer = new MainCommandBuffer(registry);
		mainBuffer.ingest(buffers);
		mainBuffer.apply();

		const spawned = findFirstEntityWith(registry, Position);
		expect(spawned).not.toBeNull();
		const data = registry.getComponent(spawned!, Position);
		expect(data?.x).toBe(7);
	});

	it('packs worker payloads across reusable pages and preserves omitted fields', () => {
		const registry = new Registry();
		const Position = component({ x: f32, y: f32 });
		const positionId = registry.registerComponent(Position);
		const components = new ComponentRegistry();
		components.register(Position, positionId);

		const entities: bigint[] = [];
		for (let i = 0; i < 2_000; i++) {
			const id = registry.createEntity([Position]);
			registry.setComponent(id, Position, { x: 99, y: 7 });
			entities.push(id);
		}

		const worker = new WorkerCommandBuffer(components);
		const main = new MainCommandBuffer(registry);
		for (let i = 0; i < entities.length; i++) {
			worker.attach(entities[i], Position, { x: i });
		}

		const first = worker.drain(true);
		expect(first).toHaveLength(3);
		main.ingest(first);

		worker.attach(entities[0], Position, { y: 0 });
		const second = worker.drain(true);
		expect(second[1]).toBe(first[1]);
		main.apply();

		expect(registry.getComponent(entities[0], Position)).toMatchObject({ x: 0, y: 7 });
		expect(registry.getComponent(entities.at(-1)!, Position)).toMatchObject({ x: 1999, y: 7 });

		registry.setComponent(entities[0], Position, { x: 100 });
		main.ingest(second);
		main.apply();
		expect(registry.getComponent(entities[0], Position)).toMatchObject({ x: 100, y: 0 });
	});

	it('clears main command buffer state', () => {
		const registry = new Registry();
		const buffer = new MainCommandBuffer(registry);
		buffer.spawn();
		expect(buffer.length).toBeGreaterThan(0);
		buffer.clear();
		expect(buffer.length).toBe(0);
	});

	it('flushes empty buffers without side effects', () => {
		const registry = new Registry();
		const buffer = new MainCommandBuffer(registry);
		expect(buffer.length).toBe(0);
		expect(() => buffer.apply()).not.toThrow();
		expect(buffer.length).toBe(0);
	});
});
