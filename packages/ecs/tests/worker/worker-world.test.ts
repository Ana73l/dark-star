import { describe, expect, it } from 'vitest';

import { f32 } from '@dark-star/schema';
import { component } from '@dark-star/entities';

import { system } from '../../src/system/system';
import { resource } from '../../src/resource';
import { World } from '../../src/world/world';
import { WorkerWorld } from '../../src/worker/worker-world';


describe('WorkerWorld', () => {
	it('applies main and peer resource deltas and skips its own', () => {
		const Counter = resource(() => ({
			count: 0,
			drainChanges(): number | undefined { return undefined; },
			applyChanges(delta: number) { this.count += delta; }
		}), { mainThreadOnly: false });
		using world = new WorkerWorld([], [], [], [Counter]);
		world.syncComponentIds([1n, 2n]);
		world.initializeResources();
		world.applyResourceChanges([
			{ id: 0, delta: 1 },
			{ id: 0, delta: 2, producer: 1 },
			{ id: 0, delta: 4, producer: 2 }
		], 1);

		expect(world.resources.get(Counter).count).toBe(5);
	});

	it('throws when executor is accessed before syncComponentIds', () => {
		const Position = component({ x: f32 });
		const world = new WorkerWorld([Position], [], []);
		expect(() => world.executor).toThrowError();
	});

	it('asserts when system/event counts do not match order', () => {
		const Position = component({ x: f32 });
		const sys = system([], () => {
		});
		const world = new WorkerWorld([Position], [sys], []);
		world.syncComponentIds([1n, 2n, 3n]);
		expect(() => world.assertOrderCounts(2, 0)).toThrowError();
	});

	it('excludes systems that cannot run in workers', () => {
		const Position = component({ x: f32 });
		const workerSystem = system([], () => {
		});
		const mainSystem = system([World], () => {
		});

		const world = new WorkerWorld([Position], [workerSystem, mainSystem], []);
		world.syncComponentIds([1n, 2n, 3n]);
		expect(world.systemOrder.length).toBe(2);
		expect(world.systems.length).toBe(1);
		expect(world.systems[0]).toBe(workerSystem);
	});

	it('disposes and clears internal arrays', () => {
		const Position = component({ x: f32 });
		const sys = system([], () => {
		});
		const world = new WorkerWorld([Position], [sys], []);
		world.syncComponentIds([1n, 2n, 3n]);
		world.dispose();
		expect(world.systems.length).toBe(0);
		expect(world.systemOrder.length).toBe(0);
		expect(world.componentOrder.length).toBe(0);
		expect(world.eventOrder.length).toBe(0);
	});
});
