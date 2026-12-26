import { describe, expect, it } from 'vitest';

import { f32 } from '@dark-star/schema';
import {
	ComponentRegistry,
	Entity,
	EcsSingleton,
	EntityIndexPage,
	TABLE_PAGE_ROW_BITS,
	Registry,
	component,
	relationship,
	getGeneration,
	getIndex,
	pageNumberFromIndex,
	slotFromIndex
} from '@dark-star/entities';

import { event } from '../../src/event/event';
import { write } from '../../src/access';
import { query } from '../../src/query/query-builder';
import { system } from '../../src/system/system';
import { WorkerWorld } from '../../src/worker/worker-world';
import { WorkerRegistry } from '../../src/worker/worker-registry';
import { WorkerTableRegistry } from '../../src/worker/worker-table-registry';
import { JobQueueControlIndex } from '../../src/system/executors/parallel/job-queue';
import { WorldRevisions } from '../../src/world/world-revisions';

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

const findEntityLocation = (entity: bigint, table: { pages: Array<{ id: number; entities: BigUint64Array }> }) => {
	for (let pageIndex = 0; pageIndex < table.pages.length; pageIndex++) {
		const page = table.pages[pageIndex];
		const entities = page.entities;
		for (let row = 0; row < entities.length; row++) {
			if (entities[row] === entity) {
				return { pageId: page.id, row };
			}
		}
	}

	return { pageId: 0, row: 0 };
};

const buildWorkerWorldWithTable = () => {
	const Position = component({ x: f32 });
	const registry = new Registry({ useSharedBuffer: true });
	registry.registerComponent(Position);

	const entity = registry.createEntity([Position]);
	registry.setComponent(entity, Position, { x: 2 });

	const table = registry.getEntityTable(entity)!;
	const columnLayout = table.columnLayout.map((entry) => ({
		componentId: entry.componentId,
		byteOffset: entry.byteOffset
	}));

	const worker = new WorkerWorld([Position], [], []);
	const componentIds = [
		registry.getComponentId(Entity),
		registry.getComponentId(EcsSingleton),
		registry.getComponentId(Position)
	];
	worker.syncComponentIds(componentIds);

	worker.tables.createTable({
		id: table.id,
		type: table.type,
		columnLayout,
		pageCapacity: table.pageCapacity,
		pageBufferSize: table.pageBufferSize
	});

	for (const page of table.pages) {
		worker.tables.createPage({
			tableId: table.id,
			pageId: page.id,
			buffer: page.buffer
		});
	}

	const location = findEntityLocation(entity, table);
	const indexBuffer = buildEntityIndexPage(entity, table.id, location.pageId, location.row);
	worker.registry.createEntityIndexPage(indexBuffer);

	return { worker, registry, Position, entity, table };
};

describe('Worker runtime', () => {
	it('reads shared relationship pages at the capacity published by the main registry', () => {
		using registry = new Registry({ useSharedBuffer: true });
		const Link = relationship({ cost: f32 }).exclusive().pageCapacity(2);
		const relationId = registry.registerComponent(Link);
		const parent = registry.createEntity();
		const pair = Link(parent);
		const first = registry.createEntity([pair]);
		registry.createEntity(4, [pair], (link, index) => {
			link.cost = index + 10;
		});
		const table = registry.getEntityTable(first)!;
		const worker = new WorkerWorld([Link], [], []);
		try {
			worker.syncComponentIds([registry.getComponentId(Entity), registry.getComponentId(EcsSingleton), relationId]);
			registry.forEachEntityIndexPage(page => worker.registry.createEntityIndexPage(page.buffer));
			worker.tables.createTable({
				id: table.id,
				type: table.type,
				pageCapacity: table.pageCapacity,
				pageBufferSize: table.pageBufferSize,
				columnLayout: table.columnLayout.map(({ componentId, byteOffset }) => ({
					componentId, byteOffset, dataComponentId: relationId
				}))
			});
			for (const page of table.pages) {
				worker.tables.createPage({ tableId: table.id, pageId: page.id, buffer: page.buffer });
			}

			const last = table.pages[2].entities[0];
			expect(worker.registry.getComponent(last, pair)?.cost).toBe(13);
			worker.registry.getComponent(last, pair)!.cost = 23;
			expect(registry.getComponent(last, pair)?.cost).toBe(23);
		} finally {
			worker.dispose();
		}
	});

	it.each([0, 8])('stamps shared page revisions with %d extra data columns', async (extraColumns) => {
		const Position = component({ x: f32 });
		const registry = new Registry({ useSharedBuffer: true, trackChanges: true });
		const revisions = WorldRevisions.allocate(registry, 1, true);
		const components = [Position, ...Array.from({ length: extraColumns }, () => component({ x: f32 }))];
		for (const descriptor of components) {
			registry.registerComponent(descriptor);
		}

		const entity = registry.createEntity(components);
		const table = registry.getEntityTable(entity)!;
		const page = table.pages[0];
		const column = registry.getComponentColumnIndex(registry.getComponentId(Position), table.id);
		let borrow = false;
		const writer = query().with(Position).select(write(Position)).system((pages) => {
			if (borrow) {
				for (const [, position] of pages) {
					position.x[0]++;
				}
			}
		}).parallel();
		using worker = new WorkerWorld(components, [writer]);
		worker.syncComponentIds([Entity, EcsSingleton, ...components].map((descriptor) => registry.getComponentId(descriptor)));
		worker.initializePageChanges(structuredClone(revisions.buffer));
		worker.tables.createTable({
			id: table.id,
			type: table.type,
			columnLayout: table.columnLayout,
			pageCapacity: table.pageCapacity,
			pageBufferSize: table.pageBufferSize
		});
		worker.tables.createPage({ tableId: table.id, pageId: page.id, buffer: structuredClone(page.buffer) });
		const batch = {
			tableIds: new Int32Array([table.id]),
			pageIds: new Int32Array([page.id]),
			rowStarts: new Int32Array([0]),
			rowEnds: new Int32Array([page.count]),
			start: 0,
			count: 1
		};

		try {
			revisions.enable();
			revisions.beginStage();
			await worker.executor.runSystemBatch(0, batch);
			revisions.endStage();
			expect(page.getChangeRevision(column)).toBe(0);

			const observed = revisions.beginStage();
			borrow = true;
			await worker.executor.runSystemBatch(0, batch);
			expect(worker.revisions.capture()).toBe(observed);
			expect(worker.registry.getWriteRevision()).toBe(revisions.current);
			expect(page.getChangeRevision(column)).toBe(revisions.current);
			expect(page.getChangeRevision(0)).toBe(0);
			expect(registry.getComponent(entity, Position, true)?.x).toBe(1);
			revisions.endStage([0]);
			expect(worker.revisions.checkpoint(0)).toBe(observed);
		} finally {
			registry.dispose();
		}
	});

	it('syncs component ids and validates order counts', () => {
		const Position = component({ x: f32 });
		const world = new WorkerWorld([Position], [], []);
		const ids = [1n, 2n, 3n];
		world.syncComponentIds(ids);

		expect(world.components.getComponentId(Position)).toBe(3n);
		expect(() => world.assertOrderCounts(0, 0)).not.toThrow();
		expect(() => world.syncComponentIds([1n])).toThrowError();
	});

	it('resolves registry components and pair ids', () => {
		const components = new ComponentRegistry();
		const tables = new WorkerTableRegistry(components);
		const registry = new WorkerRegistry(components, tables);

		const Relation = relationship();
		const Target = component({ x: f32 });
		components.register(Relation, 10n);
		components.register(Target, 11n);

		const pair = Relation(Target);
		const pairId = registry.resolveComponentId(pair);
		expect(typeof pairId).toBe('bigint');

		expect(() => registry.resolveComponentId(Relation(123n))).toThrowError();
	});

	it('returns component ids array unchanged when already resolved', () => {
		const components = new ComponentRegistry();
		const tables = new WorkerTableRegistry(components);
		const registry = new WorkerRegistry(components, tables);

		const ids = [1n, 2n, 3n];
		const resolved = registry.resolveComponentIds(ids);

		expect(resolved).toBe(ids);
	});

	it('reads component data from worker tables', () => {
		const { worker, Position, entity } = buildWorkerWorldWithTable();
		const data = worker.registry.getComponent(entity, Position);
		expect(data?.x).toBe(2);
		expect(worker.registry.hasComponent(entity, Position)).toBe(true);
		worker.registerComponentDescriptor(Position);
		worker.registerEvent(event({ amount: f32 }));
		worker.registerSystem(system([], () => {
		}));
		expect(worker.componentOrder.length).toBeGreaterThan(0);
		worker.dispose();
	});

	it('executes worker systems and job queues', async () => {
		if (typeof SharedArrayBuffer !== 'function' || typeof Atomics === 'undefined') {
			return;
		}

		const Position = component({ x: f32 });
		let runs = 0;
		const selector = query().with(Position).select(Position);
		const sys = selector.system((result) => {
			result.each((pos: { x: number }) => {
				runs += pos.x;
			});
		});

		const registry = new Registry({ useSharedBuffer: true });
		registry.registerComponent(Position);

		const entity = registry.createEntity([Position]);
		registry.setComponent(entity, Position, { x: 4 });

		const table = registry.getEntityTable(entity)!;
		registry.createEntity(table.pageCapacity, [Position]);
		registry.setComponent(table.pages[1].entities[0], Position, { x: 7 });
		const columnLayout = table.columnLayout.map((entry) => ({
			componentId: entry.componentId,
			byteOffset: entry.byteOffset
		}));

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
		const location = findEntityLocation(entity, table);
		const indexBuffer = buildEntityIndexPage(entity, table.id, location.pageId, location.row);
		world.registry.createEntityIndexPage(indexBuffer);

		await world.executor.runSystem(0);
		expect(runs).toBe(11);

		const batch = {
			tableIds: new Int32Array([table.id]),
			pageIds: new Int32Array([table.pages[0].id]),
			rowStarts: new Int32Array([0]),
			rowEnds: new Int32Array([table.pages[0].count]),
			start: 0,
			count: 1
		};

		await world.executor.runSystemBatch(0, batch);
		expect(runs).toBe(15);

		const control = new Int32Array(new SharedArrayBuffer(5 * Int32Array.BYTES_PER_ELEMENT));
		const jobQueue = {
			control,
			systemIds: new Int32Array([0]),
			tableIds: new Int32Array([table.id, table.id]),
			pageIds: new Int32Array([0, 1]),
			jobEnds: new Int32Array([2])
		};

		Atomics.store(control, JobQueueControlIndex.JobCount, 1);
		Atomics.store(control, JobQueueControlIndex.Epoch, 1);
		await world.executor.runJobQueue(jobQueue, 1);
		expect(runs).toBe(26);

		await expect(world.executor.runSystem(99)).rejects.toThrowError();

		const emptyControl = new Int32Array(new SharedArrayBuffer(5 * Int32Array.BYTES_PER_ELEMENT));
		const emptyQueue = {
			control: emptyControl,
			systemIds: new Int32Array(0),
			tableIds: new Int32Array(0),
			pageIds: new Int32Array(0),
			jobEnds: new Int32Array(0)
		};
		Atomics.store(emptyControl, JobQueueControlIndex.JobCount, 0);
		Atomics.store(emptyControl, JobQueueControlIndex.Epoch, 2);
		await world.executor.runJobQueue(emptyQueue, 2);
		world.dispose();
	});

	it('returns early when job queue is aborted before epoch match', async () => {
		if (typeof SharedArrayBuffer !== 'function' || typeof Atomics === 'undefined') {
			return;
		}

		const Position = component({ x: f32 });
		const world = new WorkerWorld([Position], [], []);
		world.syncComponentIds([1n, 2n, 3n]);

		const control = new Int32Array(new SharedArrayBuffer(5 * Int32Array.BYTES_PER_ELEMENT));
		control[0] = 0;
		control[4] = 1;
		const queue = {
			control,
			systemIds: new Int32Array(0),
			tableIds: new Int32Array(0),
			pageIds: new Int32Array(0),
			jobEnds: new Int32Array(0)
		};

		await world.executor.runJobQueue(queue, 1);
		expect(Atomics.load(control, JobQueueControlIndex.DoneCount)).toBe(0);
		world.dispose();
	});
});
