import { describe, expect, it } from 'vitest';

import { f32 } from '@dark-star/schema';

import { event } from '../../src/event/event';
import { EventRegistry } from '../../src/event/event-registry';


describe('EventRegistry', () => {
	it('caches streams per descriptor', () => {
		const registry = new EventRegistry();
		const Damage = event({ amount: f32 });

		const first = registry.resolve(Damage);
		const second = registry.resolve(Damage);
		expect(first).toBe(second);
		expect(registry.get(Damage)).toBe(first);
	});

	it('publishes warmed lane counts and clear-then-emit without a worker sync', () => {
		const Hit = event({ amount: f32 }, { pageCapacity: 2 });
		const sharedCounts = EventRegistry.allocateSharedCounts(1, 2);
		using main = new EventRegistry({ useSharedBuffer: true, sharedCounts });
		using worker = new EventRegistry({ useSharedBuffer: true, producer: 1, sharedCounts });
		const mainStream = main.register(Hit);
		const workerStream = worker.register(Hit);

		const publish = (expectSync: boolean) => {
			main.queueChanges(worker.drainChanges());
			const changes = main.publishChanges();
			expect(main.requiresWorkerSync(changes)).toBe(expectSync);
			if (expectSync) {
				worker.applyChanges(changes!);
			}
			main.publishSharedCounts(changes);
			worker.refreshSharedCounts();
		};

		mainStream.emit({ amount: 10 });
		workerStream.emit({ amount: 20 });
		publish(true);
		workerStream.emit({ amount: 30 });
		publish(false);
		expect(mainStream.get(2).amount).toBe(30);

		mainStream.clear();
		mainStream.emit(1, { amount: new Float32Array([40]) });
		publish(false);
		expect(workerStream.count).toBe(1);
		expect(workerStream.get(0).amount).toBe(40);

		workerStream.emit(1, { amount: new Float32Array([50]) });
		publish(false);
		expect(mainStream.count).toBe(2);
		expect(mainStream.get(1).amount).toBe(50);
	});

	it('keeps worker-local writes made during synchronization before counts are committed', () => {
		const Hit = event({ amount: f32 }, { pageCapacity: 2 });
		const sharedCounts = EventRegistry.allocateSharedCounts(1, 2);
		using main = new EventRegistry({ useSharedBuffer: true, sharedCounts });
		using worker = new EventRegistry({ useSharedBuffer: true, producer: 1, sharedCounts });
		const mainStream = main.register(Hit);
		const workerStream = worker.register(Hit);

		mainStream.emit({ amount: 10 });
		const initial = main.publishChanges()!;
		worker.applyChanges(initial);
		workerStream.emit({ amount: 20 });
		main.publishSharedCounts(initial);
		worker.refreshSharedCounts();
		expect(workerStream.count).toBe(2);
		expect(workerStream.get(1).amount).toBe(20);

		main.queueChanges(worker.drainChanges());
		const received = main.publishChanges()!;
		worker.applyChanges(received);
		workerStream.clear();
		workerStream.emit({ amount: 30 });
		main.publishSharedCounts(received);
		worker.refreshSharedCounts();
		expect(workerStream.count).toBe(1);
		expect(workerStream.get(0).amount).toBe(30);
	});

	it('publishes new event buffers once and reuses them for later counts and clears', () => {
		const Hit = event({ amount: f32 }, { pageCapacity: 2 });
		const main = new EventRegistry({ useSharedBuffer: true });
		const worker = new EventRegistry({ useSharedBuffer: true, producer: 1 });
		const mainStream = main.register(Hit);
		const workerStream = worker.register(Hit);

		const publish = () => {
			main.queueChanges(worker.drainChanges());
			const changes = main.publishChanges()!;
			worker.applyChanges(changes);
			return changes;
		};

		workerStream.emit({ amount: 1 });
		workerStream.emit({ amount: 2 });
		workerStream.emit({ amount: 3 });
		expect(mainStream.count).toBe(0);
		expect(publish()[0].pages?.buffers).toHaveLength(2);
		const buffers = Array.from(mainStream, ([, arrays]) => arrays.amount.buffer);

		workerStream.emit({ amount: 4 });
		expect(publish()).toEqual([{ eventId: 0, producer: 1, count: 4 }]);
		expect(mainStream.get(3).amount).toBe(4);
		expect(main.publishChanges()).toBeUndefined();

		mainStream.clear();
		expect(publish()).toEqual([{ eventId: 0, producer: 0, count: 0, clear: true }]);
		expect(workerStream.count).toBe(0);

		mainStream.emit({ amount: 10 });
		workerStream.emit({ amount: 20 });
		workerStream.emit({ amount: 30 });
		workerStream.emit({ amount: 40 });
		const changes = publish();
		expect(changes.find(({ producer }) => producer === 1)?.pages).toBeUndefined();
		expect(changes.find(({ producer }) => producer === 0)?.pages?.buffers).toHaveLength(1);
		expect(mainStream.count).toBe(4);
		expect(workerStream.get(0).amount).toBe(10);
		expect(workerStream.get(3).amount).toBe(40);
		const reused = Array.from(mainStream, ([, arrays]) => arrays.amount.buffer);
		expect(reused[1]).toBe(buffers[0]);
		expect(reused[2]).toBe(buffers[1]);

		main.dispose();
		worker.dispose();
	});
});
