import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
	Entity, EntityCommands, SystemLocal, SystemState, Time, WILDCARD_ID, World,
	component, createWorld, entityLookup, event, f32, getGeneration, getIndex,
	query, read, relationship, resource, singleton, system, tag, u32, write
} from '@dark-star/ecs';
import type { EntityId, ReactiveSystem } from '@dark-star/ecs';

describe('Reactive systems', () => {
	it('sees a complete startup batch, writes live rows and runs in registration order', async () => {
		const Health = component({ value: f32 });
		const players = query()
			.with(Health)
			.select(Entity);
		const calls: number[] = [];
		const initialize = query()
			.added(Health, [players], (entity, health, rows) => {
				expectTypeOf(entity).toEqualTypeOf<EntityId>();
				expectTypeOf(health.value).toEqualTypeOf<number>();
				for (const [count] of rows) {
					health.value += count;
				}
			})
			.meta({ name: 'initialize', description: 'Scales health', displayName: 'Initialize' });
		const observe = query()
			.added(Health, (entity, health) => {
				calls.push(health.value);
			});

		expectTypeOf(initialize).toEqualTypeOf<ReactiveSystem>();
		expect(initialize.name).toBe('initialize');
		expect(initialize.displayName).toBe('Initialize');
		expect(initialize.meta({ description: undefined }).description).toBeUndefined();
		expect(() => initialize.meta({ name: ' ' })).toThrow();

		await using world = await createWorld()
			.registerComponent(Health)
			.registerSystem(initialize)
			.registerSystem(observe)
			.registerSystem(initialize)
			.onStartup([EntityCommands], (commands) => {
				commands.spawn(3, [Health], (health, index) => {
					health.value = index;
				});
			})
			.build();

		expect(calls).toEqual([3, 4, 5]);
		await world.tick();
		expect(calls).toHaveLength(3);
	});

	it('matches the destination on addition and the source on removal, never filter membership alone', async () => {
		const Player = tag();
		const Active = tag();
		const Sleeping = tag();
		const Ignored = tag();
		const Health = component({ value: u32 }).asAoS();
		const filter = query()
			.with(Player)
			.withAny(Active, Sleeping)
			.without(Ignored);
		const calls: EntityId[] = [];
		const remove = vi.fn();
		const added = filter.added(Health, (entity, health) => {
			health.value++;
			calls.push(entity);
		});
		const removed = filter.removed(Health, remove);

		await using world = await createWorld()
			.registerComponent(Player)
			.registerComponent(Active)
			.registerComponent(Sleeping)
			.registerComponent(Ignored)
			.registerComponent(Health)
			.registerSystem(added)
			.registerSystem(removed)
			.build();

		const first = world.registry.createEntity([Player]);
		const second = world.registry.createEntity([Health, Sleeping]);
		const commands = world.commands;
		commands.spawn([Player, Active, Ignored, Health]);
		commands.attach(first, Health, { value: 10 });
		commands.attach(first, Active);
		commands.attach(second, Player);
		await world.tick();

		expect(calls).toEqual([first]);
		expect(world.registry.getComponent(first, Health)?.value).toBe(11);
		commands.attach(first, Health, { value: 20 });
		commands.detach(first, Active);
		commands.attach(first, Sleeping);
		commands.detach(second, Health);
		commands.detach(second, Player);
		await world.tick();

		expect(calls).toEqual([first]);
		expect(world.registry.getComponent(first, Health)?.value).toBe(20);
		expect(remove.mock.calls).toEqual([[second]]);
	});

	it('coalesces edits and suppresses canceled spawns, missing detaches and upserts', async () => {
		const Ready = tag();
		const added = vi.fn();
		const removed = vi.fn();
		await using world = await createWorld()
			.registerComponent(Ready)
			.registerSystem(query().added(Ready, added))
			.registerSystem(query().removed(Ready, removed))
			.build();

		const id = world.registry.createEntity();
		const commands = world.commands;
		commands.attach(id, Ready);
		commands.detach(id, Ready);
		commands.destroy(commands.spawn([Ready]));
		await world.tick();
		expect(added).not.toHaveBeenCalled();
		expect(removed).not.toHaveBeenCalled();

		commands.attach(id, Ready);
		await world.tick();
		commands.detach(id, Ready);
		commands.attach(id, Ready);
		await world.tick();
		expect(added.mock.calls).toEqual([[id]]);
		expect(removed).not.toHaveBeenCalled();
	});

	it('finishes follow-up rounds before an explicit commit returns and after all listeners see the original state', async () => {
		const Player = tag();
		const Inventory = component({ slots: u32 });
		const Equipped = tag();
		const lookup = entityLookup(read(Inventory));
		const calls: string[] = [];
		const giveInventory = query()
			.added(Player, [EntityCommands], (id, commands) => {
				commands.attach(id, Inventory, { slots: 5 });
			});
		const inspectPlayer = query()
			.added(Player, [lookup], (id, items) => {
				expect(items.has(id, Inventory)).toBe(false);
				calls.push('player');
			});
		const initialize = query()
			.added(Inventory, [EntityCommands], (id, inventory, commands) => {
				inventory.slots *= 2;
				commands.attach(id, Equipped);
				calls.push('inventory');
			});
		const equipped = query()
			.added(Equipped, [lookup], (id, items) => {
				expect(items.get(id, Inventory)?.slots).toBe(10);
				calls.push('equipped');
			});
		const spawn = system([EntityCommands, World], async (commands, world) => {
			commands.spawn([Player]);
			await world.sync.commit();
			expect(calls).toEqual(['player', 'inventory', 'equipped']);
		});

		await using world = await createWorld()
			.registerComponent(Player)
			.registerComponent(Inventory)
			.registerComponent(Equipped)
			.registerSystem(giveInventory)
			.registerSystem(spawn)
			.registerSystem(inspectPlayer)
			.registerSystem(initialize)
			.registerSystem(equipped)
			.build();

		await world.tick();
		expect(world.commands.length).toBe(0);
	});

	it('keeps state, local values, controls and parameter instances independent between worlds', async () => {
		const Ready = tag();
		const Config = singleton({ value: u32 });
		const Data = resource(() => ({ sum: 0 }));
		const Hit = event({ amount: u32 });
		const dispose = vi.fn();
		const Local = SystemLocal(() => ({ count: 0, dispose }));
		const State = SystemState({ count: u32 });
		const onReady = query()
			.added(Ready, [Local, State, Data, Config, read(Time), write(Hit)], (id, local, state, data, config, time, hit) => {
				local.count++;
				state.count++;
				data.sum += local.count + state.count + config.value;
				config.value++;
				hit.emit({ amount: time.tick });
			});
		const builder = createWorld()
			.registerComponent(Ready)
			.registerComponent(Config, { value: 1 })
			.registerResource(Data)
			.registerEvent(Hit)
			.registerSystem(onReady);
		const first = await builder.build();
		const second = await builder.build();

		first.systems.disable(onReady);
		first.commands.spawn([Ready]);
		second.commands.spawn([Ready]);
		await first.tick();
		await second.tick();
		expect(first.resources.get(Data).sum).toBe(0);
		expect(second.resources.get(Data).sum).toBe(3);
		const [[count, hits]] = second.events.resolve(Hit);
		expect(count).toBe(1);
		expect(hits.amount[0]).toBe(1);
		first.systems.enable(onReady);
		first.commands.spawn(2, [Ready]);
		await first.tick();
		expect(first.resources.get(Data).sum).toBe(9);
		expect(second.resources.get(Data).sum).toBe(3);
		expect(() => first.systems.enable(query().added(Ready, () => {}))).toThrow();
		await first.dispose();
		await second.dispose();
		expect(dispose).toHaveBeenCalledTimes(2);
	});

	it('iterates an injected resource partition on the main thread for each match', async () => {
		const Ready = tag();
		const Regions = resource(() => [{ value: 0 }, { value: 1 }]);
		const Parts = Regions.partition((regions) => regions);
		const populate = query()
			.added(Ready, [write(Parts)], (id, part) => {
				part.value++;
			});

		await using world = await createWorld()
			.registerComponent(Ready)
			.registerResource(Regions)
			.registerSystem(populate)
			.build();

		world.commands.spawn(3, [Ready]);
		await world.tick();
		expect(world.resources.get(Regions)).toEqual([{ value: 3 }, { value: 4 }]);
	});

	it('preserves generations on wildcard removal and supplies data before the target on exclusive replacement', async () => {
		const Attacking = relationship({ damage: u32 })
			.exclusive()
			.pageCapacity(2);
		const observed: EntityId[] = [];
		const removed = vi.fn();
		const onAttack = query()
			.added(Attacking(WILDCARD_ID), [read(Time)], (id, attack, target, time) => {
				expectTypeOf(target).toEqualTypeOf<EntityId>();
				attack.damage += time.tick;
				observed.push(target);
			});

		await using world = await createWorld()
			.registerComponent(Attacking)
			.registerSystem(onAttack)
			.registerSystem(query().removed(Attacking(WILDCARD_ID), removed))
			.build();

		const first = world.registry.createEntity();
		const source = world.registry.createEntity();
		const second = world.registry.createEntity();
		world.commands.attach(source, Attacking(first), { damage: 1 });
		await world.tick();
		expect(world.registry.getComponent(source, Attacking(first))?.damage).toBe(2);

		world.commands.attach(source, Attacking(second), { damage: 7 });
		await world.tick();
		expect(removed.mock.calls).toEqual([[source, first]]);
		expect(world.registry.getComponent(source, Attacking(second))?.damage).toBe(9);
		world.commands.destroy(second);
		await world.tick();

		const next = world.registry.createEntity();
		expect(getIndex(next)).toBe(getIndex(second));
		expect(getGeneration(next)).not.toBe(getGeneration(second));
		world.commands.attach(source, Attacking(next));
		await world.tick();
		world.commands.destroy(next);
		await world.tick();
		expect(observed).toEqual([first, second, next]);
		expect(removed.mock.calls).toEqual([[source, first], [source, second], [source, next]]);
	});

	it('matches every new tag pair, with a separate callback for a fixed target', async () => {
		const Owner = tag();
		const Other = tag();
		const MemberOf = relationship();
		const fixed = vi.fn();
		const wildcard = vi.fn();
		await using world = await createWorld()
			.registerComponent(Owner)
			.registerComponent(Other)
			.registerComponent(MemberOf)
			.registerSystem(query().added(MemberOf(Owner), fixed))
			.registerSystem(query().added(MemberOf(WILDCARD_ID), wildcard))
			.build();

		const source = world.registry.createEntity();
		const owner = world.registry.getComponentId(Owner);
		const other = world.registry.getComponentId(Other);
		world.commands.attach(source, MemberOf(Owner));
		world.commands.attach(source, MemberOf(Other));
		await world.tick();
		expect(fixed.mock.calls).toEqual([[source, owner]]);
		expect(wildcard.mock.calls).toEqual([[source, owner], [source, other]]);
	});

	it('filters changes by direct links and rejects traversal that needs other rows', async () => {
		const DockedAt = relationship();
		const Station = tag();
		const Ready = tag();
		const Stats = singleton({ departures: u32 });
		const initialize = vi.fn();
		const arrive = query()
			.with(DockedAt('$station'))
			.added(Ready, initialize);
		const depart = query()
			.with(Ready)
			.removed(DockedAt(WILDCARD_ID), [Stats], (entity, target, stats) => {
				expectTypeOf(entity).toEqualTypeOf<EntityId>();
				expectTypeOf(target).toEqualTypeOf<EntityId>();
				stats.departures++;
			});
		const nested = query()
			.with(DockedAt('$this', '$station', { maxDepth: 2 }));
		expect(() => nested.added(Ready, initialize)).toThrow('direct relationship');

		await using world = await createWorld()
			.registerComponent(DockedAt)
			.registerComponent(Station)
			.registerComponent(Ready)
			.registerComponent(Stats, { departures: 0 })
			.registerSystem(arrive)
			.registerSystem(depart)
			.build();
		const ship = world.registry.createEntity([DockedAt(Station)]);
		world.commands.spawn([Ready]);
		world.commands.attach(ship, Ready);
		await world.tick();
		expect(initialize.mock.calls).toEqual([[ship]]);

		world.commands.destroy(ship);
		await world.tick();
		await world.execute([read(Stats)], (stats) => {
			expect(stats.departures).toBe(1);
		});
	});

	it('handles column spawns, compacted bulk moves and grouped destruction without duplicate delivery', async () => {
		const Score = component({ value: u32 });
		const Ready = tag();
		const ids: EntityId[] = [];
		const values: number[] = [];
		const removed: EntityId[] = [];
		const count = 4_096;
		const add = query()
			.added(Score, (id, score) => {
				ids.push(id);
				score.value++;
			});
		const ready = query()
			.with(Score)
			.added(Ready, [entityLookup(read(Score))], (id, lookup) => {
				values.push(lookup.get(id, Score)!.value);
			});
		const remove = query()
			.with(Ready)
			.removed(Score, (id) => {
				removed.push(id);
			});

		await using world = await createWorld()
			.registerComponent(Score)
			.registerComponent(Ready)
			.registerSystem(add)
			.registerSystem(ready)
			.registerSystem(remove)
			.build();

		world.commands.spawn(count, [Score], (score, index) => {
			score.value = index;
		});
		await world.tick();
		expect(new Set(ids).size).toBe(count);
		for (const id of ids) {
			world.commands.attach(id, Ready);
		}
		await world.tick();
		expect(values).toEqual(Array.from({ length: count }, (_, i) => i + 1));
		for (const id of ids) {
			world.commands.destroy(id);
		}
		await world.tick();
		expect(removed).toEqual(ids);
		expect(ids).toHaveLength(count);
	});

	it('queues enabled listeners in entity order as batches grow and shrink', async () => {
		const Ready = tag();
		const calls: [EntityId, number][] = [];
		const first = query().added(Ready, (id) => {
			calls.push([id, 1]);
		});
		const second = query().added(Ready, (id) => {
			calls.push([id, 2]);
		});
		await using world = await createWorld()
			.registerComponent(Ready)
			.registerSystem(first)
			.registerSystem(second)
			.build();

		const ids = Array.from({ length: 257 }, () => world.registry.createEntity());
		for (const id of ids) {
			world.commands.attach(id, Ready);
		}
		await world.tick();
		expect(calls).toEqual(ids.flatMap((id) => [[id, 1], [id, 2]]));

		calls.length = 0;
		world.systems.disable(first);
		world.systems.disable(second);
		world.commands.spawn(12, [Ready]);
		await world.tick();
		expect(calls).toHaveLength(0);

		world.systems.enable(second);
		world.commands.spawn(5, [Ready]);
		await world.tick();
		expect(calls.map(([, listener]) => listener)).toEqual([2, 2, 2, 2, 2]);
	});

	it('keeps command order and source filters when grouped destruction revisits tables', async () => {
		const Ready = tag();
		const Player = tag();
		const calls: EntityId[] = [];
		const remove = query()
			.with(Player)
			.removed(Ready, (id) => {
				calls.push(id);
			});
		await using world = await createWorld()
			.registerComponent(Ready)
			.registerComponent(Player)
			.registerSystem(remove)
			.build();

		const expected: EntityId[] = [];
		for (let i = 0; i < 1_100; i++) {
			const player = i % 16 < 8;
			const id = world.registry.createEntity(player ? [Player, Ready] : [Ready]);
			if (player) {
				expected.push(id);
			}
			world.commands.destroy(id);
		}
		await world.tick();
		expect(calls).toEqual(expected);
	});

	it('records only the rows moved by target cleanup and resolves the current target generation', async () => {
		const Owner = relationship().pageCapacity(8);
		const removed = vi.fn();
		await using world = await createWorld()
			.registerComponent(Owner)
			.registerSystem(query().removed(Owner(WILDCARD_ID), removed))
			.build();

		world.registry.createEntity();
		const first = world.registry.createEntity();
		let target = first;
		for (let round = 0; round < 2; round++) {
			const children = Array.from({ length: 19 }, () => world.registry.createEntity([Owner(target)]));
			world.commands.destroy(target);
			await world.tick();
			expect(removed).toHaveBeenCalledTimes(children.length);
			expect(removed.mock.calls).toEqual(expect.arrayContaining(children.map((id) => [id, target])));

			removed.mockClear();
			target = world.registry.createEntity();
			expect(getIndex(target)).toBe(getIndex(first));
			expect(getGeneration(target)).not.toBe(getGeneration(first));
		}
	});

	it('rejects change-detection filters, asynchronous handlers and nested commits', async () => {
		const Health = component({ value: u32 });
		expect(() => query().withChanged(Health).added(Health, () => {})).toThrow('change-detection');
		expect(() => query().withAnyChanged(Health).removed(Health, () => {})).toThrow('change-detection');
		expect(() => query().withoutChanged(Health).added(Health, () => {})).toThrow('change-detection');

		// @ts-expect-error Async handlers cannot outlive a row view.
		const invalid = query().added(Health, async () => {});
		await using world = await createWorld()
			.registerComponent(Health)
			.registerSystem(invalid)
			.build();
		world.commands.spawn([Health]);
		await expect(world.tick()).rejects.toThrow('synchronous');

		const nested = query()
			.added(Health, [World], (id, data, world) => {
				world.commands.apply();
			});
		await using other = await createWorld()
			.registerComponent(Health)
			.registerSystem(nested)
			.build();
		other.commands.spawn([Health]);
		await expect(other.tick()).rejects.toThrow('recursively');
	});

	it('drops pending callbacks and follow-up commands when a handler fails', async () => {
		const Ready = tag();
		const Equipped = tag();
		const next = vi.fn();
		const equip = query()
			.added(Ready, [EntityCommands], (id, commands) => {
				commands.attach(id, Equipped);
				throw new Error('Initialization failed');
			});
		await using world = await createWorld()
			.registerComponent(Ready)
			.registerComponent(Equipped)
			.registerSystem(equip)
			.registerSystem(query().added(Ready, next))
			.build();
		const player = world.registry.createEntity();
		world.commands.attach(player, Ready);
		expect(() => world.commands.apply()).toThrow('Initialization failed');
		expect(world.commands.length).toBe(0);
		expect(world.registry.hasComponent(player, Ready)).toBe(true);
		expect(world.registry.hasComponent(player, Equipped)).toBe(false);
		expect(next).not.toHaveBeenCalled();

		world.systems.disable(equip);
		world.commands.spawn([Ready]);
		await world.tick();
		expect(next).toHaveBeenCalledOnce();
	});

	it('bounds feedback loops and discards pending follow-up commands on failure', async () => {
		const Ready = tag();
		const add = query()
			.added(Ready, [EntityCommands], (id, commands) => {
				commands.detach(id, Ready);
			});
		const remove = query()
			.removed(Ready, [EntityCommands], (id, commands) => {
				commands.attach(id, Ready);
			});
		await using world = await createWorld()
			.registerComponent(Ready)
			.registerSystem(add)
			.registerSystem(remove)
			.build();

		world.commands.spawn([Ready]);
		await expect(world.tick()).rejects.toThrow('round limit');
		expect(world.commands.length).toBe(0);
	});

	it('can disable and re-enable a reactive system during startup without replay', async () => {
		const Ready = tag();
		const notify = vi.fn();
		const handler = query().added(Ready, notify);
		await using world = await createWorld()
			.registerComponent(Ready)
			.registerSystem(handler)
			.onStartup([World], (world) => {
				world.systems.disable(handler);
				world.commands.spawn([Ready]);
			})
			.onStartup([World], (world) => {
				world.systems.enable(handler);
				world.commands.spawn([Ready]);
			})
			.build();

		expect(notify).toHaveBeenCalledOnce();
		await world.tick();
		expect(notify).toHaveBeenCalledOnce();
	});

	it('skips removals during disposal', async () => {
		const Ready = tag();
		const remove = vi.fn();
		const removed = query().removed(Ready, remove);
		const world = await createWorld()
			.registerComponent(Ready)
			.registerSystem(removed)
			.build();
		const id = world.registry.createEntity([Ready]);
		world.onDispose([World], (world) => {
			world.commands.destroy(id);
			world.commands.apply();
		});
		await world.dispose();
		expect(remove).not.toHaveBeenCalled();
	});
});
