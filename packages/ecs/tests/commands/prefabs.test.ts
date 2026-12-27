import { describe, expect, it } from 'vitest';

import {
	ComponentRegistry, EntityCommands, Registry, Startup, WILDCARD_ID, component, createWorld,
	from, prefab, query, read, relationship, string8, system, tag, u32, u64
} from '@dark-star/ecs';
import type { Component } from '@dark-star/ecs';

import { MainCommandBuffer, WorkerCommandBuffer } from '../../src/commands/command-buffer';

const matching = (registry: Registry, component: Component) => {
	const ids: bigint[] = [];
	const matches = registry.getTablesForComponent(registry.resolveComponentId(component));
	if (matches) {
		for (const tableId of matches.keys()) {
			for (const page of registry.getTable(tableId)!.pages) {
				ids.push(...page.entities.subarray(0, page.count));
			}
		}
	}

	return ids;
};

describe('Deferred prefab creation', () => {
	it.each([false, true])('publishes zeroed pages after reusing initialized storage (worker %s)', worker => {
		using registry = new Registry({ useSharedBuffer: true });
		const Value = component({ x: u32, y: u32 });
		const components = new ComponentRegistry();
		components.register(Value, registry.registerComponent(Value));
		const Empty = prefab().with(Value);
		const Filled = Empty.set(Value, { x: 7, y: 9 });
		const main = new MainCommandBuffer(registry);
		const remote = new WorkerCommandBuffer(components);
		const commands = worker ? remote : main;
		const apply = () => {
			if (worker) {
				main.ingest(remote.drain());
			}
			main.apply();
		};

		commands.spawn(3, Filled);
		apply();
		const [first] = matching(registry, Value);
		const capacity = registry.getEntityTable(first)!.pageCapacity;
		commands.spawn(capacity, Empty);
		commands.spawn(2, Empty);
		apply();

		const ids = matching(registry, Value);
		expect(ids).toHaveLength(capacity + 5);
		expect(registry.getComponent(ids[2], Value)).toMatchObject({ x: 7, y: 9 });
		for (const index of [3, capacity - 1, capacity, capacity + 4]) {
			expect(registry.getComponent(ids[index], Value)).toMatchObject({ x: 0, y: 0 });
		}
	});

	it.each([false, true])('preserves defaults, selections, edits and per-root links (worker %s)', worker => {
		using registry = new Registry({ useSharedBuffer: true });
		const components = new ComponentRegistry();
		const Count = component({ value: u32 });
		const Label = component({ text: string8(8) }).asAoS();
		const Owner = component({ id: u64 });
		const PartOf = relationship({ slot: u32 }).exclusive().pageCapacity(2);
		const Has = relationship().exclusive().pageCapacity(2);
		const Active = tag();
		const Ready = tag();
		for (const type of [Count, Label, Owner, PartOf, Has, Active, Ready]) {
			components.register(type, registry.registerComponent(type));
		}

		const main = new MainCommandBuffer(registry);
		const remote = new WorkerCommandBuffer(components);
		const commands = worker ? remote : main;
		const Battery = prefab()
			.with(Owner, { id: 123n })
			.with(Label, { text: 'full' });
		const Motor = prefab()
			.with(Count, { value: 10 })
			.with(Has.outgoing(), Battery);
		const Robot = prefab()
			.with(Active)
			.with(Count, { value: 5 })
			.with(PartOf.incoming(), Motor, { slot: 2 });

		commands.spawn(2, Robot);
		commands.spawn(3, Robot, [from(Battery, Label, Owner), Count, from(Motor, Count)], (label, owner, root, motor, i) => {
			expect(label.text).toBe('full');
			expect(owner.id).toBe(123n);
			label.text = 'used';
			owner.id += BigInt(i);
			root.value += i;
			motor.value += i;
		});
		const edited = commands.spawn(Robot, [Count, from(Battery, Label)], (count, label) => {
			count.value = 20;
			label.text = 'edited';
		});
		commands.detach(edited, Active);
		commands.attach(edited, Ready);
		const removed = commands.spawn(Robot);
		commands.destroy(removed);
		if (worker) {
			main.ingest(remote.drain());
		}
		main.apply();

		const robots = [...matching(registry, Active), ...matching(registry, Ready)];
		const batteries = matching(registry, Owner);
		expect(robots).toHaveLength(6);
		expect(batteries).toHaveLength(6);
		expect(matching(registry, Count)).toHaveLength(12);
		const seen = new Set<bigint>();
		for (const [i, id] of robots.entries()) {
			const link = PartOf(id);
			const parts = matching(registry, link);
			expect(parts).toHaveLength(1);
			const [part] = parts;
			const battery = batteries.find(target => registry.hasComponent(part, Has(target)))!;
			seen.add(battery);
			const offset = i >= 2 && i < 5 ? i - 2 : 0;
			expect(registry.getComponent(part, link)?.slot).toBe(2);
			expect(registry.getComponent(id, Count)?.value).toBe(i === 5 ? 20 : 5 + offset);
			expect(registry.getComponent(part, Count)?.value).toBe(10 + offset);
			expect(registry.getComponent(battery, Owner)?.id).toBe(123n + BigInt(offset));
			expect(registry.getComponent(battery, Label)?.text).toBe(i < 2 ? 'full' : i === 5 ? 'edited' : 'used');
		}
		expect(seen.size).toBe(6);
	});

	it('preserves empty endpoints and tag-only links without worker data columns', () => {
		using registry = new Registry();
		const components = new ComponentRegistry();
		const ChildOf = relationship().destroyWithTarget();
		const Root = tag();
		for (const type of [ChildOf, Root]) {
			components.register(type, registry.registerComponent(type));
		}
		const main = new MainCommandBuffer(registry);
		const worker = new WorkerCommandBuffer(components);
		const Tree = prefab().with(Root).with(ChildOf.incoming(), prefab());
		worker.spawn(3, Tree);
		const packet = worker.drain();
		expect(() => main.ingest([packet[0].slice(0, -1)])).toThrow('truncated');
		main.ingest(packet);
		main.apply();

		const roots = matching(registry, Root);
		expect(roots).toHaveLength(3);
		for (const id of roots) {
			const [child] = matching(registry, ChildOf(id));
			expect(registry.exists(child)).toBe(true);
			registry.destroyEntity(id);
			expect(registry.exists(child)).toBe(false);
		}
	});

	it('rejects invalid selections before writing and rolls back only the failing root', () => {
		using registry = new Registry();
		const Value = component({ x: u32 });
		const Other = Value.clone();
		const Attached = relationship();
		registry.registerComponent(Value);
		registry.registerComponent(Attached);
		const Part = prefab().with(Value, { x: 7 });
		const Root = prefab().with(Attached.outgoing(), Part);
		const commands = new MainCommandBuffer(registry);
		expect(() => commands.spawn(Part, [Other], () => {})).toThrow('does not belong');
		expect(() => commands.spawn(3, Root, [from(Part, Value)], (part, i) => {
			part.x = i;
			if (i === 1) {
				commands.spawn(Root);
			}
		})).toThrow();
		commands.spawn(Root);
		commands.apply();
		expect(matching(registry, Value).map(id => registry.getComponent(id, Value)?.x)).toEqual([0, 7]);
	});

	it('publishes the fully initialized hierarchy to startup reactions once', async () => {
		const PartOf = relationship({ slot: u32 });
		const Serial = component({ value: u32 });
		const Module = component({ charge: u32 });
		const Part = prefab().with(Module, { charge: 20 });
		const Robot = prefab()
			.with(Serial)
			.with(PartOf.incoming(), Part, { slot: 4 });
		const parts = Part.select(read(Module));
		const calls: number[] = [];
		const inspect = Robot.query().added(Serial, [parts], (_id, serial, rows) => {
			let charge = 0;
			for (const [count, modules] of rows) {
				for (let row = 0; row < count; row++) {
					charge += modules.charge[row];
				}
			}
			calls.push(charge + serial.value);
		});
		const links: bigint[] = [];
		const track = query().added(PartOf(WILDCARD_ID), (_id, data, target) => {
			expect(data.slot).toBe(4);
			links.push(target);
		});
		const start = system([EntityCommands], commands => {
			commands.spawn(2, Robot, [Serial, from(Part, Module)], (serial, part, index) => {
				serial.value = index;
				part.charge += index;
			});
		});

		await using world = await createWorld()
			.registerComponent(PartOf)
			.registerComponent(Serial)
			.registerComponent(Module)
			.registerSystem(inspect)
			.registerSystem(track)
			.registerSystem(start, Startup)
			.build();

		expect(links).toEqual(matching(world.registry, Serial));
		expect(calls).toEqual([41, 42]);
		await world.tick();
		expect(calls).toHaveLength(2);
	});
});
