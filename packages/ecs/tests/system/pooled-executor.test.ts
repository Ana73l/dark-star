import { describe, expect, it, vi } from 'vitest';

import { f32 } from '@dark-star/schema';
import { ComponentRegistry, Entity, Registry, component, singleton, tag } from '@dark-star/entities';

import { World } from '../../src/world/world';
import { WorldRevisions } from '../../src/world/world-revisions';
import { LocalWorldSync, PooledWorldSync } from '../../src/world/world-sync';
import { EventRegistry, event } from '../../src/event';
import { EntityCommands, MainCommandBuffer, WorkerCommandBuffer } from '../../src/commands/command-buffer';
import { read, write } from '../../src/access';
import { query } from '../../src/query/query-builder';
import { LocalExecutor } from '../../src/system/executors/local-executor';
import { PooledExecutor } from '../../src/system/executors/pooled-executor';
import { JobQueueControlIndex, WHOLE_SYSTEM_JOB } from '../../src/system/executors/parallel/job-queue';
import type { JobQueuePayload } from '../../src/worker/protocol/payloads';
import { ShardBuffer } from '../../src/system/executors/parallel/shard-buffer';
import { PostTick, PreTick } from '../../src/system/phase';
import type { Phase } from '../../src/system/phase';
import { system } from '../../src/system/system';
import type { System } from '../../src/system/system';
import { resource } from '../../src/resource';
import { ResourceStore } from '../../src/resource/resource-store';

type PoolCall = {
	method: string;
	args: unknown[];
};

class MockThreadPool {
	public readonly threads: number;
	public readonly calls: PoolCall[] = [];
	public readonly allCalls: PoolCall[] = [];

	constructor(threadCount: number) {
		this.threads = threadCount;
	}

	public call(method: string, args: unknown[] = []): Promise<unknown> {
		this.calls.push({ method, args });
		return Promise.resolve();
	}

	public all(method: string, args: unknown[] = []): Promise<unknown[]> {
		this.allCalls.push({ method, args });
		return Promise.resolve(new Array(this.threads));
	}

	public dispose(): void {}
}

const createWorld = async (registry: Registry, pool: MockThreadPool | null, resources = new ResourceStore()): Promise<World> => {
	const commands = new MainCommandBuffer(registry);
	const events = new EventRegistry({ useSharedBuffer: pool !== null });

	const services = {
		registry,
		revisions: WorldRevisions.allocate(registry),
		queries: registry.queries,
		events,
		threads: { ecs: pool },
		commands,
		sync: null as unknown as World['sync'],
		isDisposed: false,
		resources,
		dispose: async () => {}
	};

	const world = services as unknown as World;
	if (pool) {
		const sync = new PooledWorldSync(world, resources);
		sync.takePayload();
		services.sync = sync;
	} else {
		services.sync = new LocalWorldSync(world, resources);
	}
	await resources.initialize(world);

	return world;
};

describe('PooledExecutor', () => {
	it('restores phase ordering when a new archetype makes two queries overlap', async () => {
		using registry = new Registry({ useSharedBuffer: true });
		const Moving = tag();
		const Visible = tag();
		const Position = component({ x: f32 });
		registry.registerComponent(Moving);
		registry.registerComponent(Visible);
		registry.registerComponent(Position);
		registry.createEntity([Moving, Position]);
		registry.createEntity([Visible, Position]);

		const calls: string[] = [];
		const move = query()
			.with(Moving, Position)
			.select(write(Position))
			.system(rows => {
				calls.push('move');
				for (const [count, positions] of rows) {
					const x = positions.x;
					for (let row = 0; row < count; row++) {
						x[row] = 1;
					}
				}
			})
			.forceOnMainThread();
		const draw = query()
			.with(Visible, Position)
			.select(read(Position))
			.system(rows => {
				calls.push('draw');
				for (const [count, positions] of rows) {
					if (count && positions.x[0] === 1) {
						calls.push('moved');
					}
				}
			})
			.forceOnMainThread();
		const world = await createWorld(registry, new MockThreadPool(2));
		using sync = world.sync;
		const phases = new Map<System, Phase>([[draw, PostTick], [move, PreTick]]);
		using executor = new PooledExecutor(world, [draw, move], phases);

		await executor.run();
		expect(calls).toEqual(['draw', 'move']);

		calls.length = 0;
		registry.createEntity([Moving, Visible, Position]);
		await executor.run();
		expect(calls).toEqual(['move', 'draw', 'moved']);
	});

	it.each([false, true])('executes async partition jobs and stops claiming them when a job fails=%s', async (fail) => {
		const regions = [{ id: 0, count: 0 }, { id: 1, count: 0 }, { id: 2, count: 0 }];
		const Grid = resource(() => ({ regions }), { mainThreadOnly: false });
		const Region = Grid.partition((grid) => grid.regions);
		using resources = new ResourceStore([Grid]);
		using registry = new Registry({ useSharedBuffer: true });
		const pool = new MockThreadPool(2);
		const world = await createWorld(registry, pool, resources);
		using sync = world.sync;
		const apply = system([write(Region)], async (region) => {
			await Promise.resolve();
			if (fail && region.id === 1) {
				throw new Error('partition failed');
			}
			region.count++;
		}).parallel();
		using executor = new PooledExecutor(world, [apply]);

		if (fail) {
			await expect(executor.run()).rejects.toThrow('partition failed');
			expect(regions.map(({ count }) => count)).toEqual([1, 0, 0]);
		} else {
			await executor.run();
			expect(regions.map(({ count }) => count)).toEqual([1, 1, 1]);
			world.resources.get(Grid).regions = [];
			await executor.run();
			expect(regions.map(({ count }) => count)).toEqual([1, 1, 1]);
		}
		expect(pool.calls.map(({ method }) => method)).toEqual(['runJobQueue', 'runJobQueue']);
	});

	it('only submits matching changed pages and acknowledges an empty unchanged pass', async () => {
		const registry = new Registry({ useSharedBuffer: true, trackChanges: true });
		const Position = component({ x: f32 });
		registry.registerComponent(Position);
		const entity = registry.createEntity([Position]);
		const capacity = registry.getEntityTable(entity)!.pageCapacity;
		registry.createEntity(2 * capacity - 1, [Position]);

		const changedCounts: number[] = [];
		const stableCounts: number[] = [];
		const changed = query().withChanged(Position).select(Entity).system((pages) => {
			for (const [count] of pages) {
				changedCounts.push(count);
			}
		}).parallel();
		const stable = query().withoutChanged(Position).select(Entity).system((pages) => {
			for (const [count] of pages) {
				stableCounts.push(count);
			}
		}).parallel();
		const pool = new MockThreadPool(2);
		const world = { ...(await createWorld(registry, pool)), revisions: WorldRevisions.allocate(registry, 2, true) };
		using executor = new PooledExecutor(world, [changed, stable]);

		try {
			await executor.run();
			expect(changedCounts.splice(0)).toEqual([capacity, capacity]);
			expect(stableCounts.splice(0)).toEqual([]);
			expect(pool.calls).toHaveLength(0);

			registry.setComponent(entity, Position, { x: 1 });
			await executor.run();
			expect(changedCounts.splice(0)).toEqual([capacity]);
			expect(stableCounts.splice(0)).toEqual([capacity]);
			const secondQueue = pool.calls[0].args[0] as JobQueuePayload;
			expect(Atomics.load(secondQueue.control, JobQueueControlIndex.JobCount)).toBe(2);
			expect([...secondQueue.jobEnds.subarray(0, 2)]).toEqual([1, 2]);
			expect([...secondQueue.pageIds.subarray(0, 2)]).toEqual([0, 1]);

			await executor.run();
			expect(changedCounts).toEqual([]);
			expect(stableCounts).toEqual([capacity, capacity]);
		} finally {
			registry.dispose();
		}
	});

	it('queues eligible whole systems and wakes at most one worker per job', async () => {
		const registry = new Registry();
		const pool = new MockThreadPool(2);
		const ran: string[] = [];
		const first = system([], () => {
			ran.push('first');
		});
		const second = system([], () => {
			ran.push('second');
		}).rate(2);
		const main = system([], () => {
			ran.push('main');
		}).forceOnMainThread();
		const executor = new PooledExecutor(await createWorld(registry, pool), [first, second, main]);

		try {
			await executor.run();
			expect(ran).toEqual(['main', 'first']);
			expect(pool.calls.map(({ method }) => method)).toEqual(['runJobQueue']);
			await executor.run();
			expect(ran).toEqual(['main', 'first', 'main', 'first', 'second']);
			expect(pool.calls.map(({ method }) => method)).toEqual(Array(3).fill('runJobQueue'));
			expect(pool.allCalls).toHaveLength(0);
			const payload = pool.calls[1].args[0] as JobQueuePayload;
			expect(Atomics.load(payload.control, JobQueueControlIndex.JobCount)).toBe(2);
			expect([...payload.systemIds.subarray(0, 2)]).toEqual([0, 1]);
			expect([...payload.tableIds.subarray(0, 2)]).toEqual([WHOLE_SYSTEM_JOB, WHOLE_SYSTEM_JOB]);
		} finally {
			executor.dispose();
			registry.dispose();
		}
	});

	it('dispatches a singleton writer over the full query as one ordinary pooled job', async () => {
		const registry = new Registry();
		const Position = component({ x: f32 });
		const Score = singleton({ value: f32 });
		registry.registerComponent(Position);
		const scoreId = registry.registerComponent(Score);
		registry.attachComponent(scoreId, Score, { value: 0 });
		registry.createEntity([Position]);

		const selector = query().with(Position).select(Position);
		const reader = selector.system([read(Score)], () => undefined).parallel();
		const writer = selector.system([write(Score)], () => undefined).parallel();
		const independent = system([], () => undefined);
		const pool = new MockThreadPool(2);
		const executor = new PooledExecutor(await createWorld(registry, pool), [writer, independent]);

		try {
			await executor.run();

			expect(reader.isParallel).toBe(true);
			expect(writer.canRunInWorker).toBe(true);
			expect(writer.isParallel).toBe(false);
			expect(pool.calls.map(({ method }) => method)).toEqual(['runJobQueue', 'runJobQueue']);
			expect(pool.allCalls).toHaveLength(0);
			const payload = pool.calls[0].args[0] as JobQueuePayload;
			expect([...payload.systemIds.subarray(0, 2)]).toEqual([0, 1]);
			expect([...payload.tableIds.subarray(0, 2)]).toEqual([WHOLE_SYSTEM_JOB, WHOLE_SYSTEM_JOB]);
		} finally {
			executor.dispose();
			registry.dispose();
		}
	});

	it('advances the cadence of a lone parallel system once per tick', async () => {
		const registry = new Registry();
		const Position = component({ x: f32 });
		registry.registerComponent(Position);
		registry.createEntity([Position]);

		let runs = 0;
		const system = query()
			.with(Position)
			.select(Position)
			.system(() => {
				runs++;
			})
			.parallel()
			.rate(2);
		const executor = new PooledExecutor(await createWorld(registry, new MockThreadPool(2)), [system]);

		for (const expected of [0, 1, 1, 2]) {
			await executor.run(0);
			expect(runs).toBe(expected);
		}
	});

	it('runs small parallel workloads locally', async () => {
		if (typeof SharedArrayBuffer !== 'function' || typeof Atomics === 'undefined') {
			return;
		}

		const registry = new Registry();
		const Position = component({ x: f32 });
		registry.registerComponent(Position);

		const entity = registry.createEntity([Position]);
		registry.setComponent(entity, Position, { x: 1 });

		const selector = query().with(Position).select(Position);
		let runs = 0;
		const system = selector
			.system(() => {
				runs++;
			})
			.parallel();

		const pool = new MockThreadPool(2);
		const world = await createWorld(registry, pool);
		const executor = new PooledExecutor(world, [system]);

		await executor.run(0);

		expect(pool.allCalls.length).toBe(0);
		expect(pool.calls.length).toBe(0);
		expect(runs).toBe(1);
	});

	it('packs live query pages into jobs of eight across matching tables', async () => {
		using registry = new Registry();
		const Position = component({ x: f32 });
		const Tag = component();
		registry.registerComponent(Position);
		registry.registerComponent(Tag);

		const table = registry.getEntityTable(registry.createEntity([Position]))!;
		const capacity = table.pageCapacity;
		registry.createEntity(capacity * 8 - 1, [Position]);
		const empty = table.pages[1];
		while (empty.count > 0) {
			registry.destroyEntity(empty.entities[empty.count - 1]);
		}
		const tagged = registry.getEntityTable(registry.createEntity([Position, Tag]))!;
		registry.createEntity(tagged.pageCapacity, [Position, Tag]);

		const visited: number[][] = [];
		const step = query().with(Position).select(Position).system((pages) => {
			visited.push(Array.from(pages, ([count]) => count));
		}).parallel();
		const pool = new MockThreadPool(2);
		using executor = new PooledExecutor(await createWorld(registry, pool), [step]);
		await executor.run(0);

		expect(pool.calls.map(({ method }) => method)).toEqual(['runJobQueue', 'runJobQueue']);
		expect(pool.allCalls).toHaveLength(0);
		const payload = pool.calls[0].args[0] as JobQueuePayload;
		expect(Atomics.load(payload.control, JobQueueControlIndex.JobCount)).toBe(2);
		expect([...payload.jobEnds.subarray(0, 2)]).toEqual([8, 9]);
		expect([...payload.systemIds.subarray(0, 2)]).toEqual([0, 0]);
		expect([...payload.pageIds.subarray(0, 9)]).toEqual([0, 2, 3, 4, 5, 6, 7, 0, 1]);
		expect(visited).toEqual([[...Array(7).fill(capacity), tagged.pageCapacity], [1]]);
	});

	it('rebuilds shard cache after table changes', async () => {
		if (typeof SharedArrayBuffer !== 'function' || typeof Atomics === 'undefined') {
			return;
		}

		const registry = new Registry();
		const Position = component({ x: f32 });
		const Velocity = component({ x: f32 });
		registry.registerComponent(Position);
		registry.registerComponent(Velocity);

		const seed = registry.createEntity([Position]);
		const baseTable = registry.getEntityTable(seed)!;
		registry.createEntity(baseTable.pageCapacity * 9 - 1, [Position]);

		const selector = query().with(Position).select(Position);
		const sys = selector.system(() => undefined).parallel();

		const pool = new MockThreadPool(2);
		const world = await createWorld(registry, pool);
		const executor = new PooledExecutor(world, [sys]);

		await executor.run(0);
		const firstPayload = pool.calls.find((call) => call.method === 'runJobQueue')?.args[0] as JobQueuePayload;
		expect(firstPayload).toBeTruthy();

		pool.calls.length = 0;
		const newEntity = registry.createEntity([Position, Velocity]);
		registry.setComponent(newEntity, Position, { x: 1 });
		registry.setComponent(newEntity, Velocity, { x: 2 });

		await executor.run(0);

		const secondPayload = pool.calls.find((call) => call.method === 'runJobQueue')?.args[0] as JobQueuePayload;
		expect(secondPayload).toBeTruthy();
		const newTable = registry.getEntityTable(newEntity)!;
		const jobs = Atomics.load(secondPayload.control, JobQueueControlIndex.JobCount);
		expect([...secondPayload.tableIds.subarray(0, secondPayload.jobEnds[jobs - 1])]).toContain(newTable.id);
	});

	it('reschedules conflicting writers when a command creates an overlap in the same tick', async () => {
		const registry = new Registry();
		const Position = component({ x: f32 });
		const First = component();
		const Second = component();
		registry.registerComponent(Position);
		registry.registerComponent(First);
		registry.registerComponent(Second);
		registry.createEntity([Position, First]);
		registry.createEntity([Position, Second]);

		const runs: string[] = [];
		const first = query().with(Position, First).select(write(Position)).system((positions) => {
			runs.push('first');
			positions.each((position) => {
				position.x += 1;
			});
		});
		const second = query().with(Position, Second).select(write(Position)).system((positions) => {
			runs.push('second');
			positions.each((position) => {
				position.x *= 2;
			});
		});
		const createOverlap = system([World], async (world) => {
			runs.push('create');
			const { commands } = world;
			const entity = commands.spawn();
			commands.attach(entity, Position, { x: 1 });
			commands.attach(entity, First);
			commands.attach(entity, Second);
			await world.sync.commit();
		}).before(first, second).rate(2);
		const pool = new MockThreadPool(2);
		const world = await createWorld(registry, pool);
		const executor = new PooledExecutor(world, [createOverlap, first, second]);

		try {
			await executor.run();
			expect(pool.calls.map(({ method }) => method)).toEqual(['runJobQueue', 'runJobQueue']);
			const payload = pool.calls[0].args[0] as JobQueuePayload;
			expect([...payload.systemIds.subarray(0, 2)]).toEqual([1, 2]);
			pool.calls.length = 0;
			runs.length = 0;

			await executor.run();
			expect(pool.calls).toHaveLength(0);
			expect(runs).toEqual(['create', 'first', 'second']);
			const overlap = query().with(Position, First, Second).select(read(Position)).resolve(world);
			const values: number[] = [];
			overlap.each((position) => values.push(position.x));
			expect(values).toEqual([4]);
		} finally {
			executor.dispose();
			registry.dispose();
		}
	});

	it('reuses shard plans through occupancy changes and rebuilds on page allocation', async () => {
		const registry = new Registry();
		const Position = component({ x: f32 });
		const Velocity = component({ x: f32 });
		const Unrelated = component();
		registry.registerComponent(Position);
		registry.registerComponent(Velocity);
		registry.registerComponent(Unrelated);
		const entity = registry.createEntity([Position]);
		const table = registry.getEntityTable(entity)!;
		const page = table.pages[0];
		registry.createEntity([Velocity]);

		let visits = 0;
		const positions = query().with(Position).select(Position).system((rows) => {
			rows.each(() => visits++);
		}).parallel();
		const velocities = query().with(Velocity).select(Velocity).system(() => {}).parallel();
		const world = await createWorld(registry, new MockThreadPool(2));
		const executor = new PooledExecutor(world, [positions, velocities]);
		const rebuild = vi.spyOn(ShardBuffer.prototype, 'clear');

		try {
			await executor.run();
			expect(rebuild).toHaveBeenCalledTimes(2);
			expect(visits).toBe(1);
			rebuild.mockClear();

			world.commands.attach(entity, Position, { x: 1 });
			registry.createEntity([Unrelated]);
			await executor.run();
			expect(rebuild).toHaveBeenCalledTimes(0);
			expect(visits).toBe(2);

			registry.destroyEntity(entity);
			await executor.run();
			expect(rebuild).toHaveBeenCalledTimes(0);
			expect(visits).toBe(2);

			const replacement = registry.createEntity([Position]);
			expect(registry.getEntityTable(replacement)?.pages[0]).toBe(page);
			await executor.run();
			expect(rebuild).toHaveBeenCalledTimes(0);
			expect(visits).toBe(3);

			registry.createEntity([Position]);
			await executor.run();
			expect(rebuild).toHaveBeenCalledTimes(0);
			expect(visits).toBe(5);

			registry.createEntity(table.pageCapacity - 1, [Position]);
			await executor.run();
			expect(table.pages).toHaveLength(2);
			expect(rebuild).toHaveBeenCalledTimes(1);
			expect(visits).toBe(6 + table.pageCapacity);
		} finally {
			rebuild.mockRestore();
			executor.dispose();
			registry.dispose();
		}
	});

	it('uses non-jobQueue parallel path when SharedArrayBuffer is unavailable', async () => {
		const sabDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'SharedArrayBuffer');
		if (!sabDescriptor || (!sabDescriptor.writable && !sabDescriptor.configurable)) {
			return;
		}

		const originalSab = (globalThis as any).SharedArrayBuffer;
		Object.defineProperty(globalThis, 'SharedArrayBuffer', {
			value: undefined,
			configurable: true,
			writable: true
		});

		try {
			const registry = new Registry();
			const Position = component({ x: f32 });
			registry.registerComponent(Position);

			const seed = registry.createEntity([Position]);
			registry.setComponent(seed, Position, { x: 0 });
			const table = registry.getEntityTable(seed)!;
			const minParallelRows = Math.max(256, Math.floor(table.pageCapacity / 2));
			for (let i = 0; i < minParallelRows * 2; i++) {
				const entity = registry.createEntity([Position]);
				registry.setComponent(entity, Position, { x: i + 1 });
			}

			const selector = query().with(Position).select(Position);
			const sys = selector.system(() => undefined).parallel();

			const pool = new MockThreadPool(2);
			const world = await createWorld(registry, pool);
			const executor = new PooledExecutor(world, [sys]);

			await executor.run(0);

			expect(pool.allCalls.length).toBe(0);
			expect(pool.calls.length).toBeGreaterThan(0);
		} finally {
			Object.defineProperty(globalThis, 'SharedArrayBuffer', {
				value: originalSab,
				configurable: true,
				writable: true
			});
		}
	});
});

describe('Executor command boundaries', () => {
	it('dispatches a mixed queue before main-only work and drains it while main can help', async () => {
		using registry = new Registry({ useSharedBuffer: true });
		const Position = component({ x: f32 });
		registry.registerComponent(Position);
		registry.createEntity(4_000, [Position]);

		const pool = new MockThreadPool(2);
		const world = await createWorld(registry, pool);
		using sync = world.sync;
		const release = Promise.withResolvers<void>();
		let waiting = false;
		let jobsClaimedWhileWaiting = 0;
		const whole = system([], () => undefined);
		const local = system([], async () => {
			const payload = pool.calls[0]?.args[0] as JobQueuePayload;
			expect(pool.calls.map(({ method }) => method)).toEqual(['runJobQueue', 'runJobQueue']);
			expect([...payload.systemIds.subarray(0, 2)]).toEqual([1, 2]);
			expect(payload.tableIds[0]).toBe(WHOLE_SYSTEM_JOB);
			waiting = true;
			await release.promise;
			waiting = false;
		}).forceOnMainThread();
		const parallel = query().with(Position).select(write(Position)).system(() => {
			if (waiting) {
				jobsClaimedWhileWaiting++;
			}
		}).parallel();
		using executor = new PooledExecutor(world, [local, whole, parallel]);

		const tick = executor.run();
		try {
			await new Promise<void>((resolve) => setImmediate(resolve));
			expect(pool.allCalls).toHaveLength(0);
			expect(jobsClaimedWhileWaiting).toBeGreaterThan(0);
		} finally {
			release.resolve();
			await tick;
		}
	});

	it.each([1, 3])('applies deferred commands at the same boundaries with %i threads', async (threads) => {
		using registry = new Registry();
		const Tag = component();
		registry.registerComponent(Tag);

		const pool = threads > 1 ? new MockThreadPool(threads - 1) : null;
		const world = await createWorld(registry, pool);
		using sync = world.sync;
		const selector = query().with(Tag).select(Entity);
		const countRows = (result: ReturnType<typeof selector.resolve>) => {
			let count = 0;
			for (const [size] of result) {
				count += size;
			}
			return count;
		};

		const produce = selector.system([EntityCommands], (rows, commands) => {
			expect(countRows(rows)).toBe(1);
			commands.spawn([Tag]);
		});
		const flush = selector.system([World], async (rows, main) => {
			expect(countRows(rows)).toBe(1);
			await main.sync.commit();
		}).after(produce);
		const last = selector.system([EntityCommands], (rows, commands) => {
			expect(countRows(rows)).toBe(2);
			commands.spawn([Tag]);
		}).after(flush);
		const systems = [produce, flush, last];
		using executor = pool ? new PooledExecutor(world, systems) : new LocalExecutor(world, systems);

		world.commands.spawn([Tag]);
		await executor.run();

		expect(countRows(selector.resolve(world))).toBe(3);
		expect(sync.hasPendingChanges()).toBe(false);
	});

	it.each([false, true])('publishes stage changes and drains workers once with explicit commit %s', async (explicit) => {
		using registry = new Registry({ useSharedBuffer: true });
		const Tag = component();
		const Hit = event({ amount: f32 });
		const drainChanges = vi.fn<() => number | undefined>();
		const applyChanges = vi.fn<(delta: number) => void>();
		const Counter = resource(
			[EntityCommands],
			(commands) => ({ spawn: () => commands.spawn([Tag]), drainChanges, applyChanges }),
			{ mainThreadOnly: false }
		);
		registry.registerComponent(Tag);
		const pool = new MockThreadPool(2);
		using resources = new ResourceStore([Counter]);
		const world = await createWorld(registry, pool, resources);
		using sync = world.sync;
		world.events.register(Hit);
		using workerEvents = new EventRegistry({ useSharedBuffer: true, producer: 1 });
		const components = new ComponentRegistry();
		components.register(Tag, registry.getComponentId(Tag));
		using workerCommands = new WorkerCommandBuffer(components);
		workerEvents.register(Hit).emit({ amount: 5 });
		workerCommands.spawn([Tag]);
		vi.spyOn(pool, 'call').mockResolvedValueOnce({
			producer: 1,
			commandsPending: true,
			eventChanges: workerEvents.drainChanges(),
			resourceChanges: [{ id: 0, delta: 5 }]
		});
		const all = vi.spyOn(pool, 'all').mockImplementation(async (method) => {
			return method === 'drainCommands' ? [workerCommands.drain(true)] : [];
		});

		const result = query().with(Tag).select(Entity).resolve(world);
		const observe = system([World, read(Hit)], async (main, stream) => {
			expect(stream.get(0)?.amount).toBe(5);
			expect(applyChanges.mock.calls).toEqual([[5]]);
			expect(all).toHaveBeenLastCalledWith('sync', [expect.objectContaining({
				resourceChanges: [{ id: 0, delta: 5, producer: 1 }]
			})]);
			expect([...result]).toHaveLength(0);
			if (explicit) {
				await main.sync.commit();
			}
			drainChanges.mockReturnValueOnce(7);
		});
		const produce = system([write(Counter), write(Hit)], () => undefined).before(observe);
		const independent = system([], () => undefined).before(observe);
		const readAfter = system([World], () => {
			expect(all).toHaveBeenLastCalledWith('sync', [{ resourceChanges: [{ id: 0, delta: 7 }] }]);
			expect([...result]).toHaveLength(explicit ? 1 : 0);
		}).after(observe);
		using executor = new PooledExecutor(world, [produce, independent, observe, readAfter]);

		await executor.run();
		expect(all.mock.calls.filter(([method]) => method === 'drainCommands')).toHaveLength(1);
		expect([...result]).toHaveLength(1);
		expect(sync.hasPendingChanges()).toBe(false);
	});

	it('waits for started stage work before rejecting a failed tick', async () => {
		using registry = new Registry();
		const pool = new MockThreadPool(2);
		const world = await createWorld(registry, pool);
		using sync = world.sync;
		let finishWorker!: () => void;
		const pendingWork = new Promise<void>((resolve) => { finishWorker = resolve; });
		vi.spyOn(pool, 'call').mockReturnValue(pendingWork);
		const fail = system([World], () => {
			throw new Error('stage failed');
		});
		using executor = new PooledExecutor(world, [system([], () => {}), fail]);
		let settled = false;
		const tick = expect(executor.run().finally(() => { settled = true; })).rejects.toThrow('stage failed');

		try {
			await new Promise<void>((resolve) => setImmediate(resolve));
			expect(pool.call).toHaveBeenCalled();
			expect(settled).toBe(false);
		} finally {
			finishWorker();
			await tick;
		}
	});
});
