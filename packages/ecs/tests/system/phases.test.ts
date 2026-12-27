import { describe, expect, it, vi } from 'vitest';

import {
	Dispose, Entity, EntityCommands, PostTick, PreTick, Startup, SystemLocal, SystemState, Tick, Time,
	buildExecutionOrder, buildExecutionStages, component, createWorld, f32, phase, query, read,
	resource, singleton, system, tag, u32, write
} from '@dark-star/ecs';
import type { Phase, System } from '@dark-star/ecs';

import { createWorkerWorld } from '../../src/world/world-builder';

const idle = () => system([], () => {});

describe('phase ordering', () => {
	it('keeps independent work in the same stage even across nested groups', () => {
		const Health = component({ value: f32 });
		const damage = query().with(Health).select(write(Health)).system(() => {});
		const report = query().with(Health).select(read(Health)).system(() => {});
		const audio = idle();
		const systems = [report, audio, damage];
		const phases = new Map<System, Phase>([
			[report, phase(PostTick)], [audio, PostTick], [damage, phase(phase(PreTick))]
		]);

		expect(buildExecutionStages(systems, { phases })).toEqual([[1, 2], [0]]);
		expect(buildExecutionOrder(systems, phases)).toEqual([1, 2, 0]);
	});

	it('orders descendants through empty siblings and keeps explicit dependencies unconditional', () => {
		const State = singleton({ value: u32 });
		const prepare = idle();
		const update = system([write(State)], () => {}).after(prepare);
		const report = system([read(State)], () => {});
		const start = phase();
		const end = phase();
		const middle = phase().before(end);
		start.before(middle);
		const phases = new Map<System, Phase>([[update, phase(start)], [report, phase(end)]]);

		expect(buildExecutionStages([report, update, prepare], { phases })).toEqual([[2], [1], [0]]);
	});

	it('maintains the declared order across an independent middle phase', () => {
		const Config = resource(() => ({ value: 0 }));
		const first = system([write(Config)], () => {});
		const last = system([read(Config)], () => {});
		const phases = new Map<System, Phase>([[first, PreTick], [last, PostTick]]);
		expect(buildExecutionStages([last, idle(), first], { phases })).toEqual([[1, 2], [0]]);
	});

	it('rejects cycles in empty referenced groups, parents and system dependencies', async () => {
		const first = phase();
		const second = phase().after(first);
		first.after(second);
		const outer = phase();
		const inner = phase(outer).after(outer);
		for (const group of [phase().after(first), inner]) {
			await expect(createWorld().registerSystem(idle(), group).build()).rejects.toThrow(/cycle/);
		}

		const Clock = singleton({ tick: u32 });
		const report = system([read(Clock)], () => {});
		const advance = system([write(Clock)], () => {}).after(report);
		const phases = new Map<System, Phase>([[advance, PreTick]]);
		expect(() => buildExecutionOrder([advance, report], phases)).toThrow(/cycle/);
	});

	it('rejects a dependency cycle before an overlapping table is created', () => {
		const Health = component({ value: f32 });
		const readHealth = query().with(Health).select(read(Health)).system(() => {});
		const update = query().with(Health).select(write(Health)).system(() => {}).after(readHealth);
		const phases = new Map<System, Phase>([[update, PreTick]]);
		const tableSets = [new Set<number>(), new Set<number>()];

		expect(() => buildExecutionStages([readHealth, update], { phases, tableSets })).toThrow(/cycle/);
	});

	it('isolates metadata and phase assignments across builders', async () => {
		const early = phase(PreTick).meta({ name: 'early', displayName: 'Prepare' }).meta({ description: 'Inputs' });
		expect(early).toMatchObject({ name: 'early', displayName: 'Prepare', description: 'Inputs', parent: PreTick });
		expect(phase().parent).toBe(Tick);
		expect(() => early.meta({ name: ' ' })).toThrow(/non-blank/);
		expect(() => Tick.after(early)).toThrow(/Built-in/);
		expect(() => Startup.meta({ name: 'changed' })).toThrow(/Built-in/);
		expect(() => early.before(Dispose)).toThrow(/schedule/);

		const Counter = singleton({ value: u32 });
		const seen: number[] = [];
		const capture = system([read(Counter)], counter => {
			seen.push(counter.value);
		});
		const update = system([write(Counter)], counter => {
			counter.value++;
		});
		const builder = () => createWorld().registerComponent(Counter, { value: 0 }).registerSystem(capture);
		const before = builder().registerSystem(update, early).registerSystem(update, early);
		expect(() => before.registerSystem(update, PostTick)).toThrow(/another phase/);

		await using a = await before.build();
		await using b = await builder().registerSystem(update, PostTick).build();
		await a.tick();
		await b.tick();
		await a.tick();
		expect(seen).toEqual([1, 0, 2]);
	});

	it('leaves structural commands queued across tick phases and keeps reactions commit-driven', async () => {
		const Marker = tag();
		const spawn = system([EntityCommands], commands => {
			commands.spawn([Marker]);
		});
		const counts: number[] = [];
		const count = query().with(Marker).select(Entity).system(rows => {
			let total = 0;
			for (const [size] of rows) {
				total += size;
			}
			counts.push(total);
		}).after(spawn);
		const added = vi.fn();
		const observe = query().added(Marker, added);
		const builder = createWorld().registerComponent(Marker).registerSystem(observe);
		// @ts-expect-error Reactive systems have no phase registration.
		expect(() => builder.registerSystem(observe, PostTick)).toThrow(/Reactive/);
		await using world = await builder.registerSystem(count, PostTick).registerSystem(spawn, PreTick).build();
		await world.tick();
		expect(added).toHaveBeenCalledTimes(1);
		await world.tick();
		expect(counts).toEqual([0, 1]);
	});
});

describe('one-shot schedules', () => {
	it('awaits nested startup systems, applies each spawn, and disposes before resources', async () => {
		const calls: string[] = [];
		const Log = resource(() => ({
			init: () => { calls.push('init'); },
			dispose: () => { calls.push('release'); }
		}));
		const Marker = tag();
		const seed = system([EntityCommands, read(Time)], async (commands, time) => {
			await Promise.resolve();
			calls.push('seed ' + time.tick);
			commands.spawn([Marker]);
		});
		const added = query().added(Marker, () => {
			calls.push('added');
		});
		const inspect = query().with(Marker).select(Entity).system(rows => {
			for (const [size] of rows) {
				calls.push('inspect ' + size);
			}
		}).after(seed);
		const tick = system([read(Time)], time => {
			calls.push('tick ' + time.tick);
		});
		const close = system([read(Log)], async () => {
			await Promise.resolve();
			calls.push('close');
		});
		const save = system([write(Log)], () => {
			calls.push('save');
		});
		const Saving = phase(Dispose);
		const Closing = phase(Dispose).after(Saving);
		const world = await createWorld()
			.registerComponent(Marker)
			.registerResource(Log)
			.registerSystem(inspect, Startup)
			.registerSystem(tick)
			.registerSystem(seed, phase(Startup))
			.registerSystem(added)
			.registerSystem(close, Closing)
			.registerSystem(save, phase(Saving))
			.build();
		expect(calls).toEqual(['init', 'seed 0', 'added', 'inspect 1']);
		world.onDispose([], () => { calls.push('hook'); });
		await world.tick();
		await world.tick();
		await Promise.all([world.dispose(), world.dispose()]);
		expect(calls.slice(4)).toEqual(['tick 1', 'tick 2', 'save', 'close', 'hook', 'release']);
	});

	it('keeps local parameters and schema state separate from tick bindings', async () => {
		const released = vi.fn();
		const Local = SystemLocal(() => ({ dispose: released }));
		const Count = SystemState({ value: u32 }, { value: 1 });
		const values: number[] = [];
		const capture = () => system([Count, Local], count => {
			values.push(count.value++);
		});
		const world = await createWorld()
			.registerSystem(capture(), Startup)
			.registerSystem(capture())
			.registerSystem(capture(), Dispose)
			.build();
		expect(released).toHaveBeenCalledTimes(1);
		await world.tick();
		await world.tick();
		await world.dispose();
		expect(values).toEqual([1, 1, 2, 1]);
		expect(released).toHaveBeenCalledTimes(3);
	});

	it('continues cleanup on startup and disposal errors', async () => {
		const cleanup = vi.fn();
		const last = vi.fn();
		const fail = system([], async () => {
			throw new Error('failed');
		});
		await expect(createWorld()
			.registerSystem(fail, Startup)
			.registerSystem(system([], cleanup), Dispose)
			.build()).rejects.toThrow('failed');
		expect(cleanup).toHaveBeenCalledOnce();
		const world = await createWorld()
			.registerSystem(fail, Dispose)
			.registerSystem(system([], last), Dispose)
			.build();
		await expect(world.dispose()).rejects.toThrow('failed');
		expect(last).toHaveBeenCalledOnce();
		expect(world.isDisposed).toBe(true);
	});

	it('prevents explicit ordering that runs against the lifecycle', async () => {
		const tick = idle();
		await expect(createWorld().registerSystem(tick).registerSystem(idle().after(tick), Startup).build())
			.rejects.toThrow(/lifecycle/);
		await expect(createWorld().registerSystem(tick).registerSystem(idle().before(tick), Dispose).build())
			.rejects.toThrow(/lifecycle/);
	});

	it('keeps lifecycle descriptors out of the worker dispatch table', async () => {
		const tick = idle();
		const worker = await createWorkerWorld()
			.registerSystem(idle(), phase(Startup))
			.registerSystem(tick, phase(PostTick))
			.registerSystem(idle(), Dispose)
			.build();
		expect(worker.systemOrder).toEqual([tick]);
		worker.dispose();
	});
});
