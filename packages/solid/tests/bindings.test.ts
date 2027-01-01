import { createComponent, createComputed, createRoot, createSignal } from 'solid-js';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
	Entity, NIL_ID, Time, component, createWorld, event, f32, query, read, relationship, singleton, system, tag, u32, u64, write,
	type EntityId, type World
} from '@dark-star/ecs';

import { WorldProvider, useComponent, useCount, useEmit, useHas, useQuery, useSingleton, useWorld } from '../src';

// Vitest runs in Node, where Solid normally selects its non-reactive server build.
vi.mock('solid-js', () => vi.importActual('solid-js/dist/solid.js'));

const mount = <T>(world: World, setup: () => T) => createRoot(unmount => {
	let ui!: T;
	createComponent(WorldProvider, {
		world,
		get children() {
			ui = setup();

			return null;
		}
	});

	return { ui, unmount };
});

describe('WorldProvider', () => {
	it('requires an owner inside a provider', () => {
		expect(() => useWorld()).toThrow('WorldProvider');
	});

	it('shares one listener and one read per row, releasing both on unmount', async () => {
		const Wallet = singleton({ gold: u32, gems: u32 });
		await using world = await createWorld()
			.registerComponent(Wallet, { gold: 100, gems: 0 })
			.build();
		const subscribe = vi.spyOn(world, 'onAfterTick');
		const read = vi.spyOn(world.registry, 'getComponent');
		const changes: (number | undefined)[] = [];

		const { ui, unmount } = mount(world, () => {
			const wallet = useSingleton(Wallet);
			const other = useSingleton(Wallet);
			const gold = useSingleton(Wallet, value => value.gold);
			createComputed(() => { changes.push(gold()); });

			return { wallet, other, gold, world: useWorld() };
		});

		expectTypeOf(ui.gold()).toEqualTypeOf<number | undefined>();
		expect(ui.world).toBe(world);
		expect(subscribe).toHaveBeenCalledOnce();
		expect(read).toHaveBeenCalledOnce();
		const first = ui.wallet();
		expect(first).toBe(ui.other());
		expect(Object.isFrozen(first)).toBe(true);
		expect(changes).toEqual([100]);

		await world.tick();
		expect(ui.wallet()).toBe(first);
		await world.execute([write(Wallet)], wallet => { wallet.gems++; });
		expect(ui.wallet()).toBe(first);
		await world.tick();
		expect(ui.wallet()).toEqual({ gold: 100, gems: 1 });
		expect(first).toEqual({ gold: 100, gems: 0 });
		expect(changes).toEqual([100]);

		await world.execute([write(Wallet)], wallet => { wallet.gold--; });
		await world.tick();
		expect(changes).toEqual([100, 99]);
		unmount();
		read.mockClear();
		await world.tick();
		expect(read).not.toHaveBeenCalled();
		expect(world.isDisposed).toBe(false);
	});

	it('releases the old provider when the world prop changes', async () => {
		await using first = await createWorld().build();
		await using second = await createWorld().build();
		await second.tick();
		const [current, replace] = createSignal(first);
		const history: World[] = [];
		const values: (number | undefined)[] = [];

		const unmount = createRoot(dispose => {
			createComponent(WorldProvider, {
				get world() {
					return current();
				},
				get children() {
					history.push(useWorld());
					const tick = useSingleton(Time, time => time.tick);
					createComputed(() => { values.push(tick()); });

					return null;
				}
			});

			return dispose;
		});

		replace(second);
		await first.tick();
		await second.tick();
		expect(history).toEqual([first, second]);
		expect(values).toEqual([0, 1, 2]);
		unmount();
	});

	it('waits for the final commit when mounted during a tick and tolerates world-first disposal', async () => {
		const Health = component({ hp: f32 });
		const world = await createWorld().registerComponent(Health).build();
		const id = world.registry.createEntity([Health], health => { health.hp = 5; });
		const [selected, select] = createSignal<EntityId | undefined>(id);
		const pending = world.tick();
		const { ui, unmount } = mount(world, () => ({
			health: useComponent(selected, Health),
			has: useHas(selected, Health),
			members: useQuery(query().with(Health)),
			count: useCount(query().with(Health)),
			tick: useSingleton(Time)
		}));

		expect(ui.health()).toBeUndefined();
		expect(ui.tick()).toBeUndefined();
		expect(ui.has()).toBe(false);
		expect(ui.members()).toEqual([]);
		expect(ui.count()).toBe(0);
		await pending;
		expect(ui.health()?.hp).toBe(5);
		expect(ui.tick()?.tick).toBe(1);
		expect(ui.has()).toBe(true);
		expect(ui.members()).toEqual([id]);
		expect(ui.count()).toBe(1);
		await world.dispose();
		expect(ui.count()).toBe(1);
		expect(ui.health()?.hp).toBe(5);
		select(undefined);
		select(id);
		expect(ui.health()).toBeUndefined();
		expect(ui.has()).toBe(false);
		unmount();
	});

	it('does not expose partial values when mounted during an asynchronous operation', async () => {
		const Score = singleton({ value: u32 });
		await using world = await createWorld()
			.registerComponent(Score, { value: 1 })
			.build();
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		const update = world.execute([write(Score)], async score => {
			score.value = 2;
			started.resolve();
			await finish.promise;
			score.value = 3;
		});

		await started.promise;
		const { ui: score, unmount } = mount(world, () => useSingleton(Score, row => row.value));
		finish.resolve();
		await update;
		expect(score()).toBeUndefined();
		await world.tick();
		expect(score()).toBe(3);
		unmount();
	});
});

describe('entity snapshots', () => {
	it('follows a singleton selection in the same batch, including removal and index reuse', async () => {
		const Selection = singleton({ id: u64 });
		const Tower = component({ rank: u32 });
		const Enabled = tag();
		await using world = await createWorld()
			.registerComponent(Selection, { id: NIL_ID })
			.registerComponent(Tower)
			.registerComponent(Enabled)
			.build();
		const first = world.registry.createEntity([Tower], tower => { tower.rank = 1; });
		const second = world.registry.createEntity([Tower, Enabled], tower => { tower.rank = 2; });
		const values: (number | undefined)[] = [];
		const { ui, unmount } = mount(world, () => {
			const selected = useSingleton(Selection, selection => selection.id);
			const rank = useComponent(selected, Tower, tower => tower.rank);
			const enabled = useHas(selected, Enabled);
			const present = useHas(selected, Tower);
			createComputed(() => { values.push(rank()); });

			return { rank, enabled, present };
		});

		expectTypeOf(ui.rank()).toEqualTypeOf<number | undefined>();
		expect(ui.rank()).toBeUndefined();
		expect(ui.enabled()).toBe(false);
		write(Selection).resolve(world).id = first;
		await world.tick();
		expect(ui.present()).toBe(true);
		expect(ui.enabled()).toBe(false);
		write(Selection).resolve(world).id = second;
		await world.tick();
		expect(ui.enabled()).toBe(true);
		expect(values).toEqual([undefined, 1, 2]);

		world.commands.detach(second, Tower);
		await world.tick();
		expect(ui.present()).toBe(false);
		expect(ui.enabled()).toBe(true);
		expect(ui.rank()).toBeUndefined();
		world.registry.destroyEntity(second);
		world.registry.createEntity([Tower, Enabled]);
		await world.tick();
		expect(ui.enabled()).toBe(false);
		expect(ui.rank()).toBeUndefined();
		unmount();
	});

	it('shares data with surviving readers and releases a stale selection immediately', async () => {
		const Position = component({ x: f32 }).asAoS();
		await using world = await createWorld().registerComponent(Position).build();
		const id = world.registry.createEntity([Position], position => { position.x = 9; });
		const [selection, select] = createSignal<EntityId | null>(id);
		const { ui, unmount } = mount(world, () => ({
			selected: useComponent(selection, Position),
			fixed: useComponent(id, Position)
		}));

		const original = ui.fixed();
		expect(ui.selected()).toBe(original);
		select(null);
		expect(ui.selected()).toBeUndefined();
		world.registry.setComponent(id, Position, { x: 7 });
		await world.tick();
		select(id);
		expect(ui.selected()).toBe(ui.fixed());
		expect(ui.fixed()?.x).toBe(7);
		expect(original?.x).toBe(9);
		unmount();
	});

	it('retains the ID list across value changes and replaces it on membership changes', async () => {
		const Health = component({ hp: f32 });
		const Hidden = tag();
		const visible = query().with(Health).without(Hidden).select(Entity);
		await using world = await createWorld()
			.registerComponent(Health)
			.registerComponent(Hidden)
			.build();
		const resolve = vi.spyOn(visible, 'resolve');
		const { ui, unmount } = mount(world, () => ({
			visible: useQuery(visible),
			same: useQuery(visible)
		}));

		expect(resolve).toHaveBeenCalledOnce();
		expect(ui.visible()).toEqual([]);
		const first = world.registry.createEntity([Health]);
		const second = world.registry.createEntity([Health]);
		await world.tick();
		const initial = ui.visible();
		expect(initial).toEqual([first, second]);
		expect(Object.isFrozen(initial)).toBe(true);
		expect(ui.same()).toBe(initial);
		world.registry.setComponent(first, Health, { hp: 100 });
		await world.tick();
		expect(ui.visible()).toBe(initial);
		world.commands.attach(second, Hidden);
		await world.tick();
		expect(ui.visible()).toEqual([first]);
		expect(initial).toEqual([first, second]);
		world.commands.detach(second, Hidden);
		world.commands.destroy(first);
		await world.tick();
		expect(ui.visible()).toEqual([second]);
		unmount();
	});

	it('rejects change-filtered queries that do not describe the complete list', async () => {
		const Health = component({ hp: f32 });
		await using world = await createWorld().registerComponent(Health).build();

		expect(() => mount(world, () => useQuery(query().withChanged(Health)))).toThrow('change filters');
	});

	it('lists only entities related to a specific target and follows detachments', async () => {
		const OwnedBy = relationship();
		await using world = await createWorld().registerComponent(OwnedBy).build();
		const owner = world.registry.createEntity();
		const other = world.registry.createEntity();
		const tower = world.registry.createEntity();
		const owned = query().with(OwnedBy(owner)).select(Entity);
		const { ui, unmount } = mount(world, () => ({
			count: useCount(owned),
			ids: useQuery(owned)
		}));

		world.commands.attach(tower, OwnedBy(owner));
		world.commands.attach(other, OwnedBy(tower));
		await world.tick();
		expect(ui.ids()).toEqual([tower]);
		expect(ui.count()).toBe(1);
		world.commands.detach(tower, OwnedBy(owner));
		await world.tick();
		expect(ui.ids()).toEqual([]);
		expect(ui.count()).toBe(0);
		unmount();
	});
});

describe('useCount', () => {
	it('shares the count and only notifies when the committed total changes', async () => {
		const Enemy = tag();
		const Hidden = tag();
		const visible = query().with(Enemy).without(Hidden).select(Entity);
		await using world = await createWorld()
			.registerComponent(Enemy)
			.registerComponent(Hidden)
			.build();
		const first = world.registry.createEntity([Enemy]);
		const second = world.registry.createEntity([Enemy, Hidden]);
		const resolve = vi.spyOn(visible, 'resolve');
		const changes: number[] = [];
		const { ui, unmount } = mount(world, () => {
			const count = useCount(visible);
			const same = useCount(visible);
			createComputed(() => { changes.push(count()); });

			return { count, same };
		});

		expectTypeOf(ui.count()).toEqualTypeOf<number>();
		expect(resolve).toHaveBeenCalledOnce();
		expect(ui.count).toBe(ui.same);
		expect(changes).toEqual([1]);
		world.commands.attach(first, Hidden);
		world.commands.detach(second, Hidden);
		await world.tick();
		expect(changes).toEqual([1]);
		world.commands.destroy(second);
		expect(ui.count()).toBe(1);
		await world.tick();
		expect(changes).toEqual([1, 0]);
		unmount();
		world.commands.detach(first, Hidden);
		await world.tick();
		expect(ui.count()).toBe(0);
	});

	it('counts new tables and pages alongside a list on the same builder', async () => {
		const Unit = component({ x: f32, y: f32 });
		const Elite = tag();
		const units = query().with(Unit);
		await using world = await createWorld()
			.registerComponent(Unit)
			.registerComponent(Elite)
			.build();
		const { ui, unmount } = mount(world, () => ({
			ids: useQuery(units),
			count: useCount(units)
		}));

		expect(ui.count()).toBe(0);
		world.commands.spawn(4097, [Unit]);
		world.commands.spawn(3, [Unit, Elite]);
		await world.tick();
		expect(ui.count()).toBe(4100);
		expect(ui.count()).toBe(ui.ids().length);
		const initial = ui.ids();
		world.commands.destroy(initial[0]);
		world.commands.spawn([Unit]);
		await world.tick();
		expect(ui.ids()).not.toBe(initial);
		expect(ui.count()).toBe(4100);
		expect(ui.count()).toBe(ui.ids().length);
		unmount();
	});

	it('counts only the matching range when two rows share a relationship target', async () => {
		const Follows = relationship();
		await using world = await createWorld().registerComponent(Follows).build();
		const leader = world.registry.createEntity();
		const follower = world.registry.createEntity();
		world.registry.attachComponent(leader, Follows(leader));
		world.registry.attachComponent(follower, Follows(leader));
		const self = query().with(Follows('$this'));
		const { ui: count, unmount } = mount(world, () => useCount(self));

		expect(count()).toBe(1);
		world.commands.detach(leader, Follows(leader));
		await world.tick();
		expect(count()).toBe(0);
		unmount();
	});

	it('rejects partial results and extra columns', async () => {
		const Health = component({ hp: f32 });
		await using world = await createWorld().registerComponent(Health).build();
		expect(() => mount(world, () => useCount(query().withChanged(Health)))).toThrow('change filters');
		const extra = query().with(Health).select(Entity, read(Health));
		// @ts-expect-error JavaScript callers also get a descriptive setup error.
		expect(() => mount(world, () => useCount(extra))).toThrow('only Entity IDs');
	});
});

describe('useEmit', () => {
	it('publishes a copied payload between ticks and lets the game consume it once', async () => {
		const Buy = event({ cost: u32 });
		const costs: number[] = [];
		const buy = system([write(Buy)], events => {
			events.each(row => { costs.push(row.cost); });
			events.clear();
		});
		const world = await createWorld()
			.registerEvent(Buy)
			.registerSystem(buy)
			.build();
		const { ui: send, unmount } = mount(world, () => useEmit(Buy));
		const payload = { cost: 50 };
		const tick = world.tick();
		const result = send(payload);
		payload.cost = 75;
		await tick;
		expect(costs).toEqual([]);
		expect(await result).toBe(true);
		await world.tick();
		expect(costs).toEqual([50]);
		await send({ cost: 2 });
		await send({ cost: 3 });
		await world.tick();
		expect(costs).toEqual([50, 2, 3]);
		await world.dispose();
		await expect(send()).rejects.toThrow('shutting down');
		unmount();
	});

	it('reports a missing event at setup time', async () => {
		await using world = await createWorld().build();
		const Buy = event({ cost: u32 });

		expect(() => mount(world, () => useEmit(Buy))).toThrow('Register the event');
	});
});
