import { describe, expect, it } from 'vitest';

import { f32 } from '@dark-star/schema';
import {
	Entity,
	EcsSingleton,
	EntityIndexPage,
	TABLE_PAGE_ROW_BITS,
	Registry,
	component,
	getGeneration,
	getIndex,
	pageNumberFromIndex,
	singleton,
	slotFromIndex
} from '@dark-star/entities';

import { read, write } from '../../src/access';
import { query } from '../../src/query/query-builder';
import { resource } from '../../src/resource';
import { JobQueue, JobQueueControlIndex, JobQueueStateFlags, RESOURCE_PARTITION_JOB, WHOLE_SYSTEM_JOB } from '../../src/system/executors/parallel/job-queue';
import { system } from '../../src/system/system';
import { WorkerWorld } from '../../src/worker/worker-world';

const buildEntityIndexPage = (entity: bigint, tableId: number, pageId: number, row: number) => {
	const index = getIndex(entity);
	const pageNumber = pageNumberFromIndex(index);
	const slot = slotFromIndex(index);
	const page = EntityIndexPage.allocate(pageNumber, true);
	page.tableIdsBySlot[slot] = tableId >>> 0;
	page.packedLocationBySlot[slot] = (pageId << TABLE_PAGE_ROW_BITS) | row;
	page.generationBySlot[slot] = getGeneration(entity);
	return page.buffer;
};

const buildWorkerWorldWithSystem = (fn: (cursor: any) => void) => {
	const Position = component({ x: f32 });
	const registry = new Registry({ useSharedBuffer: true });
	registry.registerComponent(Position);

	const entity = registry.createEntity([Position]);
	registry.setComponent(entity, Position, { x: 4 });

	const table = registry.getEntityTable(entity)!;
	const columnLayout = table.columnLayout.map((entry) => ({
		componentId: entry.componentId,
		byteOffset: entry.byteOffset
	}));

	const selector = query().with(Position).select(Position);
	const sys = selector.system(fn);

	const world = new WorkerWorld([Position], [sys], []);
	world.syncComponentIds([
		registry.getComponentId(Entity),
		registry.getComponentId(EcsSingleton),
		registry.getComponentId(Position)
	]);

	world.tables.createTable({
		id: table.id,
		type: table.type,
		columnLayout,
		pageCapacity: table.pageCapacity,
		pageBufferSize: table.pageBufferSize
	});
	for (const page of table.pages) {
		world.tables.createPage({
			tableId: table.id,
			pageId: page.id,
			buffer: page.buffer
		});
	}

	const indexBuffer = buildEntityIndexPage(entity, table.id, table.pages[0].id, 0);
	world.registry.createEntityIndexPage(indexBuffer);

	return { world, table };
};

describe('WorkerExecutor', () => {
	it('binds the requested resource regions against the current worker collection', async () => {
		const Grid = resource(() => ({ values: [2, 3, 5] }), { mainThreadOnly: false });
		const Regions = Grid.partition((grid) => grid.values);
		const seen: number[] = [];
		const step = system([read(Regions)], async (value) => {
			await Promise.resolve();
			seen.push(value);
		}).parallel();
		using world = new WorkerWorld([], [step], [], [Grid]);
		world.syncComponentIds([1n, 2n]);
		world.initializeResources();
		const queue = new JobQueue(2);
		queue.tableIds.set([RESOURCE_PARTITION_JOB, RESOURCE_PARTITION_JOB]);
		queue.pageIds.set([2, 0]);
		queue.jobEnds.set([1, 2]);
		await world.executor.runJobQueue(queue.view, queue.publish(2));

		world.resources.get(Grid).values = [7, 11];
		queue.pageIds[0] = 1;
		await world.executor.runJobQueue(queue.view, queue.publish(1));
		expect(seen).toEqual([5, 2, 11]);
	});

	it('runs whole-system queue jobs with resolved parameters and awaits them', async () => {
		const parameter = {
			mainThreadOnly: false as const,
			conflictsWith: () => false,
			resolve: () => 2
		};
		let sum = 0;
		const first = system([parameter], async (value) => {
			await Promise.resolve();
			sum += value;
		});
		const second = system([parameter], (value) => {
			sum *= value;
		});
		const world = new WorkerWorld([], [first, second]);
		const registry = new Registry();
		const queue = new JobQueue(2);
		queue.systemIds.set([0, 1]);
		queue.tableIds.fill(WHOLE_SYSTEM_JOB);
		queue.jobEnds.set([1, 2]);

		try {
			world.syncComponentIds([registry.getComponentId(Entity), registry.getComponentId(EcsSingleton)]);
			await world.executor.runJobQueue(queue.view, queue.publish(2));
			expect(sum).toBe(4);
			expect(Atomics.load(queue.control, JobQueueControlIndex.DoneCount)).toBe(1);
		} finally {
			world.dispose();
			registry.dispose();
		}
	});

	it('reads and updates a seeded singleton through worker system parameters', async () => {
		const Score = singleton({ value: f32 });
		const registry = new Registry({ useSharedBuffer: true });
		const scoreId = registry.registerComponent(Score);
		registry.attachComponent(scoreId, Score, { value: 7 });
		const table = registry.getEntityTable(scoreId)!;

		const seen: number[] = [];
		const reader = system([read(Score)], (score) => {
			seen.push(score.value);
		});
		const writer = system([write(Score)], (score) => {
			score.value += 2;
		});
		const world = new WorkerWorld([Score], [reader, writer]);

		try {
			world.syncComponentIds([registry.getComponentId(Entity), registry.getComponentId(EcsSingleton), scoreId]);
			world.tables.createTable({
				id: table.id,
				type: table.type,
				columnLayout: table.columnLayout,
				pageCapacity: table.pageCapacity,
				pageBufferSize: table.pageBufferSize
			});

			for (const page of table.pages) {
				world.tables.createPage({ tableId: table.id, pageId: page.id, buffer: page.buffer });
			}
			registry.forEachEntityIndexPage((page) => {
				world.registry.createEntityIndexPage(page.buffer);
			});

			await world.executor.runSystem(0);
			await world.executor.runSystem(1);
			await world.executor.runSystem(0);

			expect(seen).toEqual([7, 9]);
			expect(registry.getComponent(scoreId, Score)?.value).toBe(9);
		} finally {
			world.dispose();
			registry.dispose();
		}
	});

	it('rejects invalid system ids and skips empty batches', async () => {
		const { world, table } = buildWorkerWorldWithSystem(() => {
		});

		await expect(world.executor.runSystemBatch(99, {
			tableIds: new Int32Array([table.id]),
			pageIds: new Int32Array([table.pages[0].id]),
			rowStarts: new Int32Array([0]),
			rowEnds: new Int32Array([table.pages[0].count]),
			start: 0,
			count: 1
		})).rejects.toThrowError();

		await world.executor.runSystemBatch(0, {
			tableIds: new Int32Array(0),
			pageIds: new Int32Array(0),
			rowStarts: new Int32Array(0),
			rowEnds: new Int32Array(0),
			start: 0,
			count: 0
		});

		world.dispose();
	});

	it('marks abort when a job throws and increments done count', async () => {
		if (typeof SharedArrayBuffer !== 'function' || typeof Atomics === 'undefined') {
			return;
		}

		const { world, table } = buildWorkerWorldWithSystem(() => {
			throw new Error('boom');
		});

		const control = new Int32Array(new SharedArrayBuffer(5 * Int32Array.BYTES_PER_ELEMENT));
		const queue = {
			control,
			systemIds: new Int32Array([0]),
			tableIds: new Int32Array([table.id]),
			pageIds: new Int32Array([table.pages[0].id]),
			jobEnds: new Int32Array([1])
		};

		Atomics.store(control, JobQueueControlIndex.JobCount, 1);
		Atomics.store(control, JobQueueControlIndex.Epoch, 1);

		await expect(world.executor.runJobQueue(queue, 1)).rejects.toThrowError();
		expect(Atomics.load(control, JobQueueControlIndex.StateFlags) & JobQueueStateFlags.Abort).toBe(1);
		expect(Atomics.load(control, JobQueueControlIndex.DoneCount)).toBe(1);

		world.dispose();
	});

	it('skips invalid system ids in job queue', async () => {
		if (typeof SharedArrayBuffer !== 'function' || typeof Atomics === 'undefined') {
			return;
		}

		let runs = 0;
		const { world, table } = buildWorkerWorldWithSystem(() => {
			runs++;
		});

		const control = new Int32Array(new SharedArrayBuffer(5 * Int32Array.BYTES_PER_ELEMENT));
		const queue = {
			control,
			systemIds: new Int32Array([99]),
			tableIds: new Int32Array([table.id]),
			pageIds: new Int32Array([table.pages[0].id]),
			jobEnds: new Int32Array([1])
		};

		Atomics.store(control, JobQueueControlIndex.JobCount, 1);
		Atomics.store(control, JobQueueControlIndex.Epoch, 2);

		await world.executor.runJobQueue(queue, 2);
		expect(runs).toBe(0);
		expect(Atomics.load(control, JobQueueControlIndex.DoneCount)).toBe(1);

		world.dispose();
	});

	it('handles waitAsync not-equal loops before epoch matches', async () => {
		if (typeof SharedArrayBuffer !== 'function' || typeof Atomics === 'undefined') {
			return;
		}

		const originalWaitAsync = (Atomics as any).waitAsync;
		if (typeof originalWaitAsync !== 'function') {
			return;
		}

		const { world } = buildWorkerWorldWithSystem(() => {
		});

		const control = new Int32Array(new SharedArrayBuffer(5 * Int32Array.BYTES_PER_ELEMENT));
		const queue = {
			control,
			systemIds: new Int32Array(0),
			tableIds: new Int32Array(0),
			pageIds: new Int32Array(0),
			jobEnds: new Int32Array(0)
		};

		Atomics.store(control, JobQueueControlIndex.JobCount, 0);
		Atomics.store(control, JobQueueControlIndex.Epoch, 0);

		let calls = 0;
		(Atomics as any).waitAsync = (buffer: Int32Array, index: number, value: number) => {
			calls++;
			if (calls === 1) {
				return { async: false, value: 'not-equal' };
			}
			Atomics.store(buffer, index, value + 2);
			return { async: false, value: 'ok' };
		};

		try {
			await world.executor.runJobQueue(queue, 2);
			expect(calls).toBeGreaterThanOrEqual(2);
			expect(Atomics.load(control, JobQueueControlIndex.DoneCount)).toBe(1);
		} finally {
			(Atomics as any).waitAsync = originalWaitAsync;
			world.dispose();
		}
	});
});
