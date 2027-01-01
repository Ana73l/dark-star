import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import { f32 } from '@dark-star/schema';
import { ComponentRegistry, component, singleton, tag } from '@dark-star/entities';

import { Startup, SystemLocal, SystemState, Time, u8, u64 } from '../../src';
import { event } from '../../src/event/event';
import { EntityCommands, WorkerCommandBuffer } from '../../src/commands';
import { system } from '../../src/system/system';
import { Executor } from '../../src/system';
import type { System } from '../../src/system';
import { thread } from '../../src/threads/thread';
import { createWorkerWorld, createWorld } from '../../src/world/world-builder';
import { MainWorld } from '../../src/world/main-world';
import { World } from '../../src/world/world';
import { resource } from '../../src/resource';
import type { ResourceChanges, ResourceLifecycle } from '../../src/resource';
import { read, write } from '../../src/access';
import { query } from '../../src/query/query-builder';
import { buildExecutionStages } from '../../src/system/system-schedule';
import type { WorkerInitPayload, WorkerSyncPayload } from '../../src/worker/protocol/payloads';

let lastPool: any = null;

vi.mock('@dark-star/threads', () => {
	class ThreadHandle {
		public readonly source: any;
		public readonly options: any;

		constructor(source: any, options: any = {}) {
			this.source = source;
			this.options = options;
		}

		dispose(): void {
		}
	}

	const createThreadPool = vi.fn((_source: any, _options: any, opts: { threadCount: number }) => {
		const pool = {
			threads: opts.threadCount,
			dispose: vi.fn(),
			all: vi.fn(async (method: string) => {
				if (method === 'drainCommands') {
					return [];
				}
				return new Array(opts.threadCount).fill(undefined);
			}),
			call: vi.fn()
		};
		lastPool = pool;
		return pool;
	});

	return { ThreadHandle, createThreadPool };
});

class ResourceA {
	static created = 0;
	constructor() {
		ResourceA.created++;
	}
}

const Resource = resource(() => new ResourceA());

describe('MainWorld', () => {
	it('builds a single-threaded world with resources and events', async () => {
		ResourceA.created = 0;
		const Position = component({ x: f32 });
		const Hit = event({ amount: f32 });

		const world = await createWorld()
			.registerComponent(Position)
			.registerResource(Resource)
			.registerEvent(Hit)
			.build();

		expect(world.registry.getComponentId(Position)).not.toBe(0n);
		const entity = world.registry.createEntity([Position]);
		expect(world.registry.getEntityTable(entity)?.pages[0].buffer).toBeInstanceOf(ArrayBuffer);
		const hits = world.events.resolve(Hit);
		hits.emit();
		const [[, arrays]] = hits;
		expect(arrays.amount.buffer).toBeInstanceOf(ArrayBuffer);
		expect(ResourceA.created).toBe(1);
		expect(world.resources.get(Resource)).toBeInstanceOf(ResourceA);

		await world.dispose();
	});

	it('requires bootstrap path for multithreaded worlds', async () => {
		await expect(MainWorld.create({ threadCount: 2 })).rejects.toThrow('Worker bootstrap path is required');
	});

	it('initializes resource and singleton dependencies before injecting the cached resource', async () => {
		const Settings = singleton({ scale: f32 });
		const Base = resource([read(Settings)], (settings) => settings.scale * 2, { mainThreadOnly: false });
		const Derived = resource(
			[Base, read(Settings)],
			(base, settings) => ({ value: base + settings.scale }),
			{ mainThreadOnly: false }
		);
		let value = 0;
		const readDerived = system([read(Derived)], (derived) => {
			value = derived.value;
		});
		const world = await createWorld()
			.registerComponent(Settings, { scale: 7 })
			.registerResource(Derived)
			.registerResource(Base)
			.registerSystem(readDerived)
			.build();
		try {
			await world.tick();
			expect(value).toBe(21);
			expect(readDerived.canRunInWorker).toBe(true);
			expect(system([read(Resource)], () => undefined).canRunInWorker).toBe(false);
			expect(world.sync.hasPendingChanges()).toBe(false);
		} finally {
			await world.dispose();
		}
	});

	it('binds resource factories per world without changing descriptor identity or dependencies', async () => {
		const Settings = singleton({ scale: f32 });
		const Value = resource([read(Settings)], (settings) => ({ value: settings.scale }), { mainThreadOnly: false });
		const Derived = resource([Value], (value) => value.value * 2, { mainThreadOnly: false });
		const builder = createWorld()
			.registerComponent(Settings, { scale: 3 })
			.registerResource(Derived)
			.registerResource(Value, (settings) => ({ value: settings.scale + 5 }))
			.registerResource(Value);
		await using first = await builder.build();
		await using second = await builder.registerResource(Value, (settings) => ({ value: settings.scale + 10 })).build();
		await using fallback = await createWorld()
			.registerComponent(Settings, { scale: 3 })
			.registerResource(Value)
			.build();

		expect(first.resources.get(Value).value).toBe(8);
		expect(first.resources.get(Derived)).toBe(16);
		expect(second.resources.get(Value).value).toBe(13);
		expect(second.resources.get(Derived)).toBe(26);
		expect(fallback.resources.get(Value).value).toBe(3);
	});

	it('uses the bootstrap resource factory in the worker and applies its initial changes', async () => {
		const Value = resource(() => ({
			value: 0,
			drainChanges(): number | undefined { return undefined; },
			applyChanges(value: number) { this.value = value; }
		}), { mainThreadOnly: false });
		const Derived = resource([Value], (value) => value.value * 2, { mainThreadOnly: false });
		const factory = () => ({
			value: 5,
			drainChanges(): number | undefined { return this.value; },
			applyChanges(value: number) { this.value = value + 1; }
		});
		using worker = await createWorkerWorld()
			.registerResource(Derived)
			.registerResource(Value, factory)
			.build();
		worker.syncComponentIds([1n, 2n, 3n]);
		worker.initializeResources([{ id: 1, delta: 9 }]);

		expect(worker.resources.get(Value).value).toBe(10);
		expect(worker.resources.get(Derived)).toBe(20);
	});

	it('creates every resource before awaiting initialization in dependency order', async () => {
		const Settings = singleton({ scale: f32 });
		const calls: string[] = [];
		const Base = resource([read(Settings)], (settings) => {
			calls.push(`create base with ${settings.scale}`);
			return {
				value: 0,
				async init() {
					calls.push('init base');
					await Promise.resolve();
					this.value = settings.scale;
					calls.push('base ready');
				}
			};
		});
		const Peer = resource(() => {
			calls.push('create peer');
			return 2;
		});
		const Derived = resource([Base, World], (base, world) => {
			calls.push(`create derived with ${base.value}`);
			return {
				value: 0,
				init() {
					calls.push('init derived');
					this.value = base.value * world.resources.get(Peer);
				}
			};
		});
		const inspectDerived = system([read(Derived)], (derived) => {
			calls.push(`startup with ${derived.value}`);
		});

		const world = await createWorld()
			.registerComponent(Settings, { scale: 7 })
			.registerResource(Derived)
			.registerResource(Base)
			.registerResource(Peer)
			.registerSystem(inspectDerived, Startup)
			.build();

		try {
			const expected = [
				'create base with 7', 'create derived with 0', 'create peer',
				'init base', 'base ready', 'init derived', 'startup with 14'
			];
			expect(calls).toEqual(expected);
			expect(world.resources.get(Derived).value).toBe(14);
			await world.tick();
			expect(calls).toEqual(expected);
		} finally {
			await world.dispose();
		}
	});

	it('synchronizes resource changes to an existing worker binding without resending storage', async () => {
		class Counter implements ResourceLifecycle, ResourceChanges<number> {
			#pending = false;
			public initialized = false;
			constructor(public value: number) {}
			async init(): Promise<void> {
				await Promise.resolve();
				this.initialized = true;
				this.set(5);
			}
			set(value: number): void {
				this.value = value;
				this.#pending = true;
			}
			drainChanges(): number | undefined {
				if (this.#pending) {
					this.#pending = false;
					return this.value;
				}
			}
			applyChanges(value: number): void {
				this.value = value;
			}
			dispose(): void {
				this.value = 0;
			}
		}
		const SharedCounter = resource(() => new Counter(0), { mainThreadOnly: false });
		const Offset = singleton({ value: f32 });
		const InitialCount = resource(
			[SharedCounter, read(Offset)],
			(counter, offset) => ({
				value: counter.value + offset.value,
				init() {
					this.value = counter.value + offset.value;
				}
			}),
			{ mainThreadOnly: false }
		);
		const Position = component({ x: f32 });
		const reads: number[] = [];
		const reader = system([read(SharedCounter)], (counter) => { reads.push(counter.value); });
		const otherReader = system([read(SharedCounter)], () => undefined);
		const writer = query().with(Position).select(Position)
			.system([write(SharedCounter)], () => undefined).parallel();
		expect(writer.isParallel).toBe(true);
		expect(buildExecutionStages([reader, otherReader, writer])).toEqual([[0, 1], [2]]);

		const descriptors = [Resource, InitialCount, SharedCounter];
		const mainBuilder = createWorld().useThreads(2, 'worker-bootstrap.js').registerComponent(Offset, { value: 2 });
		const workerBuilder = createWorkerWorld().registerComponent(Offset).registerSystem(reader);
		for (const descriptor of descriptors) {
			mainBuilder.registerResource(descriptor);
			workerBuilder.registerResource(descriptor);
		}
		const world = await mainBuilder.build();
		const worker = await workerBuilder.build();
		const mainBinding = world.resources.get(SharedCounter);
		let workerBinding: Counter | undefined;
		try {
			expect(mainBinding.initialized).toBe(true);
			expect(world.resources.get(InitialCount).value).toBe(7);
			const init: WorkerInitPayload = lastPool.all.mock.calls.find((call: unknown[]) => call[0] === 'init')[1](0)[0];
			expect(init.resourceCount).toBe(3);
			expect(init.sync.resourceChanges).toEqual([{ id: 2, delta: 5 }]);
			worker.syncComponentIds(init.componentIds);
			for (const table of init.sync.createdTables ?? []) {
				worker.tables.createTable(table);
			}
			for (const page of init.sync.createdTablePages ?? []) {
				worker.tables.createPage(page);
			}
			for (const buffer of init.sync.createdEntityIndexPages ?? []) {
				worker.registry.createEntityIndexPage(buffer);
			}

			worker.initializeResources(init.sync.resourceChanges);
			workerBinding = worker.resources.get(SharedCounter);
			expect(workerBinding).toBeInstanceOf(Counter);
			expect(workerBinding).not.toBe(mainBinding);
			expect(workerBinding.initialized).toBe(false);
			expect(worker.resources.get(InitialCount).value).toBe(7);
			expect(() => worker.resources.get(Resource)).toThrow('Resource is not initialized');
			await worker.executor.runSystem(0);

			mainBinding.set(20);
			await world.tick();
			const sync: WorkerSyncPayload = lastPool.all.mock.calls.find((call: unknown[]) => call[0] === 'sync')[1][0];
			expect(sync).toEqual({ resourceChanges: [{ id: 2, delta: 20 }] });
			worker.applyResourceChanges(sync.resourceChanges ?? []);
			await worker.executor.runSystem(0);
			expect(reads).toEqual([5, 20]);
			expect(worker.resources.get(SharedCounter)).toBe(workerBinding);
			const sent = lastPool.all.mock.calls.length;
			await world.tick();
			expect(lastPool.all.mock.calls.length).toBe(sent);
		} finally {
			worker.dispose();
			await world.dispose();
		}

		expect(workerBinding?.value).toBe(0);
		expect(mainBinding.value).toBe(0);
		expect(lastPool.all).toHaveBeenCalledWith('dispose');
	});

	it.each([
		{ mode: 'throws', fail(error: Error): never { throw error; } },
		{ mode: 'rejects', fail: (error: Error) => Promise.reject(error) }
	])('disposes created resources when init $mode', async ({ fail }) => {
		const calls: string[] = [];
		const Base = resource(() => ({
			init() {
				calls.push('init base');
				return fail(new Error('Resource init failed'));
			},
			dispose() {
				calls.push('dispose base');
			}
		}));
		const Derived = resource([Base], () => ({
			init() {
				calls.push('init derived');
			},
			dispose() {
				calls.push('dispose derived');
			}
		}));

		const recordStartup = system([], () => {
			calls.push('startup');
		});

		const build = createWorld()
			.registerResource(Derived)
			.registerResource(Base)
			.registerSystem(recordStartup, Startup)
			.build();
		await expect(build).rejects.toThrow('Resource init failed');
		expect(calls).toEqual(['init base', 'dispose derived', 'dispose base']);
	});

	it('disposes dependencies after their dependents even if a resource disposer fails', async () => {
		const disposed: string[] = [];
		const Base = resource(() => ({ [Symbol.dispose]: () => disposed.push('base') }));
		const Derived = resource([Base], () => ({
			dispose() {
				disposed.push('derived');
				throw new Error('Invalid resource');
			}
		}));
		const world = await createWorld().registerResource(Derived).registerResource(Base).build();

		await expect(world.dispose()).rejects.toThrow('Resource disposal failed');
		expect(world.isDisposed).toBe(true);
		expect(disposed).toEqual(['derived', 'base']);
	});

	it('rejects a shared resource that supplies only one change method at runtime', async () => {
		const incomplete = resource((): unknown => ({ applyChanges() {} }), { mainThreadOnly: false });
		await expect(createWorld().registerResource(incomplete).build()).rejects.toThrow(
			'A shared resource may omit both change hooks. If it defines either one, both drainChanges() and applyChanges() are required.'
		);
	});

	it('rejects main-only dependencies in shared factories at runtime', async () => {
		const Shared = resource([Resource] as unknown as readonly [], () => ({}), { mainThreadOnly: false });

		await expect(createWorld().registerResource(Resource).registerResource(Shared).build()).rejects.toThrow(
			'Shared resources require worker-resolvable dependencies'
		);
	});

	it('ignores bootstrap path when threadCount is 1', async () => {
		const world = await createWorld().useThreads(1, 'ignored').build();
		expect(world.threads.ecs).toBeNull();
		await world.dispose();
	});

	it('uses a single thread when shared memory is unavailable', async () => {
		lastPool = null;
		const Position = component({ x: f32 });
		const Hit = event({ amount: f32 });
		let runs = 0;
		const sys = system([], () => {
			runs++;
		});

		vi.stubGlobal('SharedArrayBuffer', undefined);
		try {
			const world = await createWorld()
				.useThreads(2, 'unused-worker-bootstrap.js')
				.registerComponent(Position)
				.registerEvent(Hit)
				.registerSystem(sys)
				.build();
			try {
				const entity = world.registry.createEntity([Position]);
				expect(lastPool).toBeNull();
				expect(world.threads.ecs).toBeNull();
				expect(world.registry.getEntityTable(entity)?.pages[0].buffer).toBeInstanceOf(ArrayBuffer);
				const hits = world.events.resolve(Hit);
				hits.emit();
				const [[, arrays]] = hits;
				expect(arrays.amount.buffer).toBeInstanceOf(ArrayBuffer);
				await world.tick(0);
				expect(runs).toBe(1);
			} finally {
				await world.dispose();
			}
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('disposes idempotently', async () => {
		const world = await createWorld().build();
		expect(world.isDisposed).toBe(false);
		await world.dispose();
		expect(world.isDisposed).toBe(true);
		await world.dispose();
	});

	it.each([1, 2])('seeds the world in startup order with %i requested threads', async (threadCount) => {
		const Position = component({ x: f32 });
		const rows = query().with(Position).select(read(Position));
		const Settings = singleton({ value: f32 });
		const Setup = resource([read(Settings)], (settings) => ({
			value: 0,
			init() {
				this.value = settings.value;
			}
		}));
		let startupRuns = 0;
		const seedPosition = system([EntityCommands, read(Setup)], async (commands, setup) => {
			await Promise.resolve();
			commands.spawn([Position], (position) => {
				position.x = setup.value;
			});
			startupRuns++;
		});
		const inspectPosition = system([rows], (positions) => {
			const [[count, values]] = positions;
			expect(count).toBe(1);
			expect(values.x[0]).toBe(7);
		})
			.after(seedPosition);

		await using world = await createWorld()
			.useThreads(threadCount, 'worker-bootstrap.js')
			.registerComponent(Position)
			.registerComponent(Settings, { value: 7 })
			.registerResource(Setup)
			.registerSystem(seedPosition, Startup)
			.registerSystem(inspectPosition, Startup)
			.build();

		if (threadCount > 1) {
			const initCall = lastPool.all.mock.calls.find((call: unknown[]) => call[0] === 'init');
			const [payload]: [WorkerInitPayload] = initCall[1](0);
			expect(payload.systemCount).toBe(0);
			const positionId = world.registry.getComponentId(Position);
			const table = payload.sync.createdTables?.find(({ type }) => type.includes(positionId));
			expect(table).toBeDefined();
			expect(payload.sync.createdTablePages?.some(({ tableId }) => tableId === table?.id)).toBe(true);
			expect(lastPool.all.mock.calls.map(([method]: [string]) => method)).toEqual(['init']);
		}

		await world.tick();
		expect(startupRuns).toBe(1);
	});

	it('serializes on-demand work and ticks and returns only after committing commands', async () => {
		const Position = component({ x: f32 });
		const rows = query().with(Position).select(read(Position));
		const tickEntered = Promise.withResolvers<void>();
		const releaseTick = Promise.withResolvers<void>();
		const executionEntered = Promise.withResolvers<void>();
		const releaseExecution = Promise.withResolvers<void>();
		const order: string[] = [];
		const update = system([], async () => {
			order.push('tick');
			tickEntered.resolve();
			await releaseTick.promise;
		});
		await using world = await createWorld().registerComponent(Position).registerSystem(update).build();
		const tick = world.tick();
		await tickEntered.promise;

		const spawn = world.execute([EntityCommands], async (commands) => {
			order.push('spawn');
			executionEntered.resolve();
			await releaseExecution.promise;
			commands.spawn([Position], (position) => {
				position.x = 12;
			});
			return 12;
		});
		const inspect = world.execute([rows], (positions) => {
			order.push('inspect');
			const [[, batch]] = positions;
			return batch.x[0];
		});
		expectTypeOf(spawn).toEqualTypeOf<Promise<number>>();

		releaseTick.resolve();
		await tick;
		await executionEntered.promise;
		const next = world.tick();
		const afterTick = world.execute([], () => {
			order.push('after next tick');
		});
		releaseExecution.resolve();
		await expect(spawn).resolves.toBe(12);
		await expect(inspect).resolves.toBe(12);
		await next;
		await afterTick;
		expect(order).toEqual(['tick', 'spawn', 'inspect', 'tick', 'after next tick']);
	});

	it('drains worker edits and publishes reactive follow-up rounds together without worker system slots', async () => {
		const Player = tag();
		const Score = component({ points: f32 });
		const setup = query()
			.added(Player, [EntityCommands], (id, commands) => {
				commands.attach(id, Score, { points: 2 });
			});
		const initialize = query()
			.added(Score, [SystemState({ extra: f32 }, { extra: 5 })], (id, score, state) => {
				score.points += state.extra;
			});

		await using world = await createWorld()
			.useThreads(2, 'worker-bootstrap.js')
			.registerComponent(Player)
			.registerComponent(Score)
			.registerSystem(setup)
			.registerSystem(system([], () => {}))
			.registerSystem(initialize)
			.build();
		const [init]: [WorkerInitPayload] = lastPool.all.mock.calls[0][1](0);
		expect(init.systemCount).toBe(1);
		expect(init.systemStateBuffer).toBeUndefined();

		const components = new ComponentRegistry();
		components.register(Player, world.registry.getComponentId(Player));
		using worker = new WorkerCommandBuffer(components);
		const id = world.registry.createEntity();
		worker.attach(id, Player);
		lastPool.all.mockResolvedValueOnce([worker.drain(), undefined]);
		await world.sync.commit();
		expect(world.registry.getComponent(id, Score)?.points).toBe(7);
		expect(lastPool.all.mock.calls.map(([method]: [string]) => method)).toEqual(['init', 'drainCommands', 'sync']);
	});

	it('waits for an explicit commit and publishes on-demand changes to the worker pool', async () => {
		const Position = component({ x: f32 });
		await using world = await createWorld()
			.useThreads(2, 'worker-bootstrap.js')
			.registerComponent(Position)
			.build();
		const drain = Promise.withResolvers<unknown[]>();
		lastPool.all.mockReturnValueOnce(drain.promise);
		const commit = world.sync.commit();
		const callback = vi.fn((commands: typeof world.commands) => {
			commands.spawn([Position]);
		});
		const execution = world.execute([World], (main) => callback(main.commands));
		await Promise.resolve();
		await Promise.resolve();
		expect(callback).not.toHaveBeenCalled();
		drain.resolve([]);
		await commit;
		await execution;
		expect(callback).toHaveBeenCalledOnce();
		const syncCall = lastPool.all.mock.calls.find((call: unknown[]) => call[0] === 'sync');
		const [payload]: [WorkerSyncPayload] = syncCall[1];
		expect(payload.createdTablePages).toHaveLength(1);
	});

	it('publishes tracked writes and queued commands when an on-demand callback fails', async () => {
		const Position = component({ x: f32 });
		const writer = query().with(Position).select(write(Position));
		const observed: number[] = [];
		const observe = query().withChanged(Position).select(read(Position)).system((positions) => {
			for (const [count, values] of positions) {
				for (let row = 0; row < count; row++) {
					observed.push(values.x[row]);
				}
			}
		});
		const spawnPosition = system([EntityCommands], (commands) => {
			commands.spawn([Position]);
		});

		await using world = await createWorld().registerComponent(Position).registerSystem(observe)
			.registerSystem(spawnPosition, Startup)
			.build();
		await world.tick();
		expect(observed.splice(0)).toEqual([0]);
		await world.tick();
		expect(observed).toEqual([]);

		await expect(world.execute([writer, EntityCommands], (positions, commands) => {
			const [[, values]] = positions;
			values.x[0] = 5;
			commands.spawn([Position], (position) => {
				position.x = 7;
			});
			throw new Error('execution failed');
		})).rejects.toThrow('execution failed');
		await world.tick();
		expect(observed).toEqual([5, 7]);
	});

	it.each([1, 2])('publishes the final commit once per tick with %i requested threads', async (threadCount) => {
		const Ready = tag();
		const initialize = system([World], (world) => {
			world.onAfterTick(publish);
		});
		const attach = system([EntityCommands], (commands) => {
			commands.attach(id, Ready);
		}).forceOnMainThread();
		const publish = vi.fn((main: World) => {
			expect(main).toBe(world);
			expect(main.registry.hasComponent(id, Ready)).toBe(true);
		});
		await using world = await createWorld()
			.useThreads(threadCount, 'worker-bootstrap.js')
			.registerComponent(Ready)
			.registerSystem(initialize, Startup)
			.registerSystem(attach)
			.build();
		const id = await world.execute([World], main => main.registry.createEntity());
		expect(publish).not.toHaveBeenCalled();

		expect(world.isBusy).toBe(false);
		const tick = world.tick();
		expect(world.isBusy).toBe(true);
		expect(world.tick()).toBe(tick);
		await tick;
		expect(world.isBusy).toBe(false);
		expect(publish).toHaveBeenCalledOnce();
	});

	it('keeps listener order when callbacks unsubscribe and subscribe during publication', async () => {
		const world = await createWorld().build();
		const calls: number[] = [];
		const stop = world.onAfterTick(() => {
			stop();
			cancel();
			world.onAfterTick(() => { calls.push(3); });
			calls.push(1);
		});
		const cancel = world.onAfterTick(() => { calls.push(2); });
		world.onAfterTick(() => { calls.push(4); });
		await world.tick();
		stop();
		expect(calls).toEqual([1, 4]);

		const tick = world.tick();
		const disposal = world.dispose();
		expect(() => world.onAfterTick(vi.fn())).toThrow('shutting down');
		expect(() => world.onDispose(vi.fn())).toThrow('shutting down');
		await tick;
		await disposal;
		expect(calls).toEqual([1, 4, 4, 3]);
	});

	it('reports listener errors after publication without sealing a committed world', async () => {
		await using world = await createWorld().build();
		const fail = () => { throw new Error('listener failed'); };
		const stopFirst = world.onAfterTick(fail);
		const stopSecond = world.onAfterTick(fail);
		const publish = vi.fn();
		world.onAfterTick(publish);

		await expect(world.tick()).rejects.toBeInstanceOf(AggregateError);
		stopFirst();
		await expect(world.tick()).rejects.toThrow('listener failed');
		stopSecond();
		await world.tick();
		expect(publish).toHaveBeenCalledTimes(3);
	});

	it('waits for on-demand work and runs shutdown hooks before releasing resources', async () => {
		const release = Promise.withResolvers<void>();
		const order: string[] = [];
		const Data = resource(() => ({
			value: 0,
			dispose() {
				order.push('resource disposed');
			}
		}));
		const world = await createWorld().registerResource(Data).build();
		const removed = vi.fn();
		world.onDispose(removed)();
		world.onDispose(async (closing) => {
			const data = closing.resources.get(Data);
			await Promise.resolve();
			order.push(`shutdown ${data.value}`);
			throw new Error('shutdown hook failed');
		});
		world.onDispose(() => {
			order.push('another hook');
		});
		const execution = world.execute([write(Data)], async (data) => {
			await release.promise;
			data.value = 1;
		});
		const shutdown = world.dispose();
		const rejected = expect(shutdown).rejects.toThrow('shutdown hook failed');
		expect(world.dispose()).toBe(shutdown);
		expect(order).toEqual([]);

		release.resolve();
		await execution;
		await rejected;
		await expect(world.execute([], () => {})).rejects.toThrow('shutting down');
		expect(removed).not.toHaveBeenCalled();
		expect(order).toEqual(['shutdown 1', 'another hook', 'resource disposed']);
		expect(world.isDisposed).toBe(true);
	});

	it('updates the clock before the executor and advances once for coalesced ticks', async () => {
		const readings: number[][] = [];
		const clock = read(Time);
		let duringRun: Promise<void> | undefined;

		class CustomExecutor extends Executor {
			constructor(world: World, systems: Iterable<System>) {
				super(world, systems);
			}

			public override async run(deltaTime = 0): Promise<void> {
				const time = clock.resolve(world);
				readings.push([time.deltaSeconds, time.elapsedSeconds, time.tick]);
				expect(time.deltaSeconds).toBe(deltaTime);
				duringRun = world.tick(3);
			}
		}

		await using world = await createWorld().useExecutor(CustomExecutor).build();
		const time = clock.resolve(world);
		expect([time.deltaSeconds, time.elapsedSeconds, time.tick]).toEqual([0, 0, 0]);
		const first = world.tick(0.1);
		expect(world.tick(2)).toBe(first);
		await first;
		expect(duringRun).toBe(first);
		expect(readings).toEqual([[0.1, 0.1, 1]]);

		const next = world.tick(0.2);
		expect(next).not.toBe(first);
		await next;
		await world.tick();
		expect(readings).toEqual([[0.1, 0.1, 1], [0.2, 0.1 + 0.2, 2], [0, 0.1 + 0.2, 3]]);
	});

	it.each([1, 2])('waits for the active tick during shutdown with %i requested threads', async (threadCount) => {
		let resume!: () => void;
		const paused = new Promise<void>((resolve) => { resume = resolve; });
		const sys = system([EntityCommands], async (commands) => {
			await paused;
			commands.spawn();
		});
		const world = await createWorld().useThreads(threadCount, 'worker-bootstrap.js').registerSystem(sys).build();
		const tick = world.tick();
		const shutdown = world.dispose();

		try {
			// The active tick can finish using its world, while new ticks are blocked.
			expect(world.dispose()).toBe(shutdown);
			expect(world.tick()).toBe(tick);
			expect(world.isDisposed).toBe(false);
			if (threadCount > 1) {
				expect(lastPool.all).not.toHaveBeenCalledWith('dispose');
			}
		} finally {
			resume();
			await tick;
			await shutdown;
		}

		expect(world.isDisposed).toBe(true);
		await expect(world.tick()).rejects.toThrow('shutting down');
		if (threadCount > 1) {
			expect(lastPool.all).toHaveBeenCalledWith('dispose');
		}
	});

	it('waits for an explicit commit before disposing worker worlds', async () => {
		const world = await createWorld().useThreads(2, 'worker-bootstrap.js').build();
		const { sync } = world;
		let finishDrain!: (buffers: unknown[]) => void;
		const drain = new Promise<unknown[]>((resolve) => { finishDrain = resolve; });
		lastPool.all.mockReturnValueOnce(drain);
		const commit = sync.commit();
		const disposal = world.dispose();

		try {
			await Promise.resolve();
			await expect(sync.commit()).rejects.toThrow('synchronization is closed');
			expect(lastPool.all).not.toHaveBeenCalledWith('dispose');
		} finally {
			finishDrain([]);
			await commit;
			await disposal;
		}

		expect(lastPool.all).toHaveBeenCalledWith('dispose');
		expect(world.isDisposed).toBe(true);
	});

	it.each([1, 2])('shares the active tick rejection and seals the world with %i requested threads', async (threadCount) => {
		let resume!: () => void;
		const paused = new Promise<void>((resolve) => { resume = resolve; });
		const sys = system([EntityCommands], async (commands) => {
			await paused;
			commands.spawn();
			throw new Error('system failed');
		});
		await using world = await createWorld().useThreads(threadCount, 'worker-bootstrap.js').registerSystem(sys).build();
		const publish = vi.fn();
		world.onAfterTick(publish);
		const tick = world.tick();
		const failed = expect(tick).rejects.toThrow('system failed');
		try {
			expect(world.tick()).toBe(tick);
		} finally {
			resume();
			await failed;
		}

		expect(publish).not.toHaveBeenCalled();
		await expect(world.tick()).rejects.toThrow('world tick failed');
		await expect(Promise.resolve().then(() => world.sync.commit())).rejects.toThrow('synchronization');
	});

	it('disposes a world when the active tick fails during shutdown', async () => {
		const sys = system([], () => {
			throw new Error('system failed');
		});
		const world = await createWorld().registerSystem(sys).build();
		const tick = expect(world.tick()).rejects.toThrow('system failed');

		await world.dispose();
		await tick;
		expect(world.isDisposed).toBe(true);
	});

	it('guards accessors after dispose', async () => {
		const world = await createWorld().build();
		await world.dispose();
		expect(() => world.registry).toThrow();
		expect(() => world.events).toThrow();
		expect(() => world.threads).toThrow();
		expect(() => world.commands).toThrow();
		expect(() => world.sync).toThrow();
	});

	it('runs registered systems once when de-duplicated', async () => {
		let runs = 0;
		const sys = system([], () => {
			runs++;
		});

		const world = await createWorld().registerSystem(sys).build();
		world.systems.disable(sys);
		await world.tick(0);
		expect(runs).toBe(0);
		world.systems.enable(sys);
		await world.tick(0);
		expect(runs).toBe(1);
		await world.dispose();
	});

	it('registers dedicated threads into the world', async () => {
		const workerThread = thread('worker.js');
		const world = await createWorld().registerThread(workerThread).build();
		expect(world.threads.dedicatedCount).toBe(1);
		expect(world.threads.dedicated.get(workerThread)).toBeTruthy();
		await world.dispose();
	});

	it('uses shared storage and initializes the requested worker pool', async () => {
		lastPool = null;
		const Position = component({ x: f32 });
		const Hit = event({ amount: f32 });
		const ticks: number[][] = [];
		const sys = system([read(Time)], (time) => {
			ticks.push([time.deltaSeconds, time.elapsedSeconds, time.tick]);
		});

		await using world = await createWorld()
			.useThreads(2, 'worker-bootstrap.js')
			.registerComponent(Position)
			.registerEvent(Hit)
			.registerSystem(sys)
			.build();

		expect(lastPool).toBeTruthy();
		const initCall = lastPool.all.mock.calls.find((call: any[]) => call[0] === 'init');
		expect(initCall).toBeTruthy();
		const payload: WorkerInitPayload = initCall[1](0)[0];
		expect(payload.eventProducer).toBe(1);
		expect(initCall[1](1)[0].eventProducer).toBe(2);
		expect(payload.bootstrapPath).toBe('worker-bootstrap.js');
		expect(payload.componentIds).toHaveLength(4);
		expect(payload.componentIds).toContain(world.registry.getComponentId(Time));
		expect(payload.systemCount).toBe(1);
		expect(payload.eventCount).toBe(1);
		const entity = world.registry.createEntity([Position]);
		expect(world.registry.getEntityTable(entity)?.pages[0].buffer).toBeInstanceOf(SharedArrayBuffer);
		const hits = world.events.resolve(Hit);
		hits.emit();
		const [[, arrays]] = hits;
		expect(arrays.amount.buffer).toBeInstanceOf(SharedArrayBuffer);

		using worker = await createWorkerWorld()
			.registerComponent(Position)
			.registerEvent(Hit)
			.registerSystem(sys)
			.build();
		worker.syncComponentIds(payload.componentIds);
		for (const table of payload.sync.createdTables ?? []) {
			worker.tables.createTable(table);
		}
		for (const page of payload.sync.createdTablePages ?? []) {
			worker.tables.createPage(page);
		}
		for (const buffer of payload.sync.createdEntityIndexPages ?? []) {
			worker.registry.createEntityIndexPage(buffer);
		}
		await worker.executor.runSystem(0);
		await world.tick(0.125);
		await worker.executor.runSystem(0);
		expect(ticks.at(0)).toEqual([0, 0, 0]);
		expect(ticks.at(-1)).toEqual([0.125, 0.125, 1]);
	});

	it('shares system state with worker executors and binds independent locals', async () => {
		const observations: Array<[number, bigint, number]> = [];
		const disposed = vi.fn();
		const Scratch = SystemLocal(() => ({ count: 0, dispose: disposed }));
		const mainOnly = system([SystemState({ flag: u8 }), Scratch], () => {}).forceOnMainThread();
		const step = system([
			SystemState({ count: u8, total: u64 }, { count: 2, total: 10n }),
			Scratch
		], (state, local) => {
			state.count++;
			state.total += 5n;
			observations.push([state.count, state.total, ++local.count]);
		}).after(mainOnly);
		const prepare = () => createWorkerWorld().registerSystem(mainOnly).registerSystem(step);

		await using world = await createWorld()
			.useThreads(2, 'worker-bootstrap.js')
			.registerSystem(mainOnly)
			.registerSystem(step)
			.build();
		const payload: WorkerInitPayload = lastPool.all.mock.calls.find((call: unknown[]) => call[0] === 'init')[1](0)[0];
		expect(payload.systemStateBuffer).toBeInstanceOf(SharedArrayBuffer);
		using first = await prepare().build();
		using second = await prepare().build();
		for (const worker of [first, second]) {
			worker.syncComponentIds(payload.componentIds);
			worker.initializePageChanges(payload.revisionBuffer);
			worker.initializeResources(payload.sync.resourceChanges, payload.systemStateBuffer);
		}

		// The main executor's prebound state and both worker views refer to one row.
		await first.executor.runSystem(1);
		await second.executor.runSystem(1);
		await first.executor.runSystem(1);
		await second.executor.runSystem(1);
		await world.tick();
		await first.executor.runSystem(1);
		expect(observations).toEqual([[3, 15n, 1], [4, 20n, 1], [5, 25n, 2], [6, 30n, 2], [7, 35n, 1], [8, 40n, 3]]);

		first.dispose();
		second.dispose();
		expect(disposed).toHaveBeenCalledTimes(2);
		await world.dispose();
		expect(disposed).toHaveBeenCalledTimes(4);
	});
});
