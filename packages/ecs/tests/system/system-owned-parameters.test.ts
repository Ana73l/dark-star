import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
	SystemLocal, SystemState, bool, component, createWorld, f64, query, read, resource,
	string16, system, u8, u32, u64, write
} from '@dark-star/ecs';

import { buildExecutionStages } from '../../src/system/system-schedule';

describe('System-owned parameters', () => {
	it('retains independently initialized schema state for every slot and world', async () => {
		const State = SystemState({
			count: u32,
			elapsed: f64,
			id: u64,
			active: bool,
			label: string16(12)
		}, { elapsed: 0.25, id: 8n, label: 'ready' });
		const observations: unknown[][] = [];
		const update = system([State, write(State), read(State)], (a, b, c) => {
			expectTypeOf(c).toEqualTypeOf<Readonly<{
				count: number; elapsed: number; id: bigint; active: boolean; label: string;
			}>>();
			a.count++;
			a.elapsed += 0.5;
			a.id++;
			a.active = true;
			a.label = 'running';
			b.count += 2;
			observations.push([a.count, a.elapsed, a.id, a.active, a.label, b.count, c.count, c.label]);
			expect(Object.getOwnPropertyDescriptor(Object.getPrototypeOf(c), 'count')?.set).toBeUndefined();
		});
		const other = system([State], (state) => {
			state.count += 3;
			observations.push([state.count]);
		});
		expect(buildExecutionStages([update, other])).toEqual([[0, 1]]);

		const prepare = () => createWorld().registerSystem(update).registerSystem(other);
		await using first = await prepare().build();
		await using second = await prepare().build();
		await first.tick();
		await first.tick();
		await second.tick();

		expect(observations).toEqual([
			[1, 0.75, 9n, true, 'running', 2, 0, 'ready'], [3],
			[2, 1.25, 10n, true, 'running', 4, 0, 'ready'], [6],
			[1, 0.75, 9n, true, 'running', 2, 0, 'ready'], [3]
		]);
	});

	it('creates one local per parameter slot, reuses it, and disposes it with its world', async () => {
		const dispose = vi.fn();
		const symbolDispose = vi.fn();
		const factory = vi.fn(() => ({ count: 0, dispose }));
		const Scratch = SystemLocal(factory);
		const seen: number[][] = [];
		const update = system([Scratch, Scratch, SystemLocal(() => ({ [Symbol.dispose]: symbolDispose }))], (a, b) => {
			seen.push([++a.count, b.count += 2]);
		});
		const other = system([Scratch], (value) => {
			seen.push([++value.count]);
		});
		expect(buildExecutionStages([update, other])).toEqual([[0, 1]]);

		const prepare = () => createWorld().registerSystem(update).registerSystem(other);
		const first = await prepare().build();
		await using second = await prepare().build();
		expect(factory).toHaveBeenCalledTimes(6);
		await first.tick();
		await first.tick();
		await second.tick();
		expect(seen).toEqual([[1, 2], [1], [2, 4], [2], [1, 2], [1]]);
		expect(factory).toHaveBeenCalledTimes(6);

		await first.dispose();
		await first.dispose();
		expect(dispose).toHaveBeenCalledTimes(3);
		expect(symbolDispose).toHaveBeenCalledTimes(1);
		await second.tick();
		expect(seen.slice(-2)).toEqual([[2, 4], [2]]);
	});

	it('permits local and readonly state parameters in parallel systems', () => {
		const Position = component({ x: f64 });
		const State = SystemState({ counter: u32 });
		const Scratch = SystemLocal(() => new Uint32Array(16));
		const rows = query().with(Position).select(write(Position));
		const Grid = resource(() => ({ regions: [1, 2] }), { mainThreadOnly: false });
		const Region = Grid.partition((grid) => grid.regions);

		expect(rows.system([Scratch, read(State)], () => {}).parallel().isParallel).toBe(true);
		expect(rows.system([State], () => {}).parallel().isParallel).toBe(false);
		expect(rows.system([write(State)], () => {}).parallel().isParallel).toBe(false);
		expect(system([write(Region), Scratch, read(State)], () => {}).parallel().isParallel).toBe(true);
		expect(system([write(Region), State], () => {}).parallel().isParallel).toBe(false);
		expect(system([write(Region), write(State)], () => {}).parallel().isParallel).toBe(false);
	});

	it('disposes previously bound locals when a later factory fails', async () => {
		const dispose = vi.fn();
		const update = system([
			SystemLocal(() => ({ dispose })),
			SystemLocal(() => { throw new Error('local factory failed'); })
		], () => {});

		await expect(createWorld().registerSystem(update).build()).rejects.toThrow('local factory failed');
		expect(dispose).toHaveBeenCalledTimes(1);
	});

	it('disposes remaining locals when a disposal hook fails', async () => {
		const dispose = vi.fn();
		const update = system([
			SystemLocal(() => ({ dispose })),
			SystemLocal(() => ({ dispose() { throw new Error('local disposal failed'); } }))
		], () => {});
		const world = await createWorld().registerSystem(update).build();

		await expect(world.dispose()).rejects.toThrow('System local disposal failed');
		expect(dispose).toHaveBeenCalledTimes(1);
	});

	it('requires an owning registered system for both parameter types', async () => {
		await using world = await createWorld().build();
		await expect(Promise.resolve().then(() => world.execute([SystemLocal(() => 1)], () => {})))
			.rejects.toThrow('require a registered system');
		await expect(Promise.resolve().then(() => world.execute([SystemState({ value: u8 })], () => {})))
			.rejects.toThrow('require a registered system');
	});
});
