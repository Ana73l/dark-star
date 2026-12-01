import { describe, expect, it, vi } from 'vitest';


vi.mock('@dark-star/threads', () => ({
	expose: (api: any) => api
}));

import api from '../../src/worker/ecs-worker';
import { state } from '../fixtures/ecs-worker-bootstrap.mjs';

const resetState = () => {
	state.componentIds = null;
	state.pageChanges = null;
	state.orderCounts = null;
	state.initialResourceChanges = null;
	state.eventInitialization = null;
	state.eventChanges.length = 0;
	state.resourceChanges.length = 0;
	state.pendingResourceChanges = undefined;
	state.tables.length = 0;
	state.pages.length = 0;
	state.entityPages.length = 0;
	state.runSystem.length = 0;
	state.runSystemBatch.length = 0;
	state.runJobQueue.length = 0;
	state.drainCount = 0;
	state.disposeCount = 0;
	state.flushResult.length = 0;
};

describe('ecs-worker api', () => {

	it('asserts when called before init', () => {
		resetState();
		expect(() => api.sync({} as any)).toThrowError();
	});

	it.each(['ecs-worker-bootstrap', 'ecs-worker-builder-bootstrap', 'ecs-worker-builder-factory-bootstrap'])('initializes world from %s and applies sync payloads', async (fixture) => {
		resetState();
		const bootstrapPath = new URL(`../fixtures/${fixture}.mjs`, import.meta.url).href;
		const flushBuffer = new ArrayBuffer(8);
		const pageBuffer = new ArrayBuffer(16);
		const entityPageBuffer = new ArrayBuffer(8);
		const revisionBuffer = new SharedArrayBuffer(32);

		await api.init({
			bootstrapPath,
			revisionBuffer,
			componentIds: [1n, 2n],
			systemCount: 2,
			eventCount: 1,
			eventProducer: 1,
			resourceCount: 1,
			sync: {
				eventChanges: [{ eventId: 0, producer: 0, count: 1 }],
				resourceChanges: [{ id: 0, delta: { count: 1 } }],
				createdTables: [
					{
						id: 1,
						type: new BigInt64Array([1n]),
						columnLayout: [{ componentId: 1n, byteOffset: 0 }],
						pageCapacity: 1,
						pageBufferSize: 16
					}
				],
				createdTablePages: [
					{ tableId: 1, pageId: 0, buffer: pageBuffer }
				],
				createdEntityIndexPages: [entityPageBuffer]
			}
		});

		expect(state.componentIds).toEqual([1n, 2n]);
		expect(state.pageChanges).toBe(revisionBuffer);
		expect(state.orderCounts).toEqual([2, 1, 1]);
		expect(state.eventInitialization).toEqual({ producer: 1, changes: [{ eventId: 0, producer: 0, count: 1 }] });
		expect(state.initialResourceChanges).toEqual([{ id: 0, delta: { count: 1 } }]);
		api.sync({ resourceChanges: [{ id: 0, delta: 2 }] });
		api.sync({ eventChanges: [{ eventId: 0, producer: 0, count: 2 }] });
		expect(state.eventChanges).toEqual([{ eventId: 0, producer: 0, count: 2 }]);
		expect(state.resourceChanges).toEqual([{ id: 0, delta: 2 }]);
		expect(state.tables.length).toBe(1);
		expect(state.pages.length).toBe(1);
		expect(state.entityPages.length).toBe(1);
		expect(state.tables[0].id).toBe(1);
		expect(Array.from(state.tables[0].type)).toEqual([1n]);
		expect(state.tables[0].pageCapacity).toBe(1);
		expect(state.tables[0].pageBufferSize).toBe(16);
		expect(state.tables[0].columnLayout).toEqual([{ componentId: 1n, byteOffset: 0 }]);
		expect(state.pages[0]).toEqual({ tableId: 1, pageId: 0, buffer: pageBuffer });
		expect(state.entityPages[0]).toBe(entityPageBuffer);

		state.flushResult.push(flushBuffer);
		state.pendingResourceChanges = [{ id: 0, delta: 7 }];
		await expect(api.runSystem(3)).resolves.toEqual({
			producer: 1,
			commandsPending: true,
			resourceChanges: [{ id: 0, delta: 7 }]
		});
		await api.runSystemBatch(4, {
			tableIds: new Int32Array(0),
			pageIds: new Int32Array(0),
			rowStarts: new Int32Array(0),
			rowEnds: new Int32Array(0),
			start: 0,
			count: 0
		});
		await api.runJobQueue({
			control: new Int32Array(0),
			systemIds: new Int32Array(0),
			tableIds: new Int32Array(0),
			pageIds: new Int32Array(0),
			jobEnds: new Int32Array(0)
		}, 7);

		const drained = api.drainCommands();
		expect(drained).toBe(state.flushResult);
		expect(drained[0]).toBe(flushBuffer);
		expect(state.runSystem).toEqual([3]);
		expect(state.runSystemBatch.length).toBe(1);
		expect(state.runJobQueue.length).toBe(1);
		expect(state.drainCount).toBe(1);

		api.dispose();
		api.dispose();
		expect(state.disposeCount).toBe(1);
		expect(() => api.sync({})).toThrow('Worker world is not initialized');
	});
});
