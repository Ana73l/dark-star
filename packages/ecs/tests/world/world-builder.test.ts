import { describe, expect, it, vi } from 'vitest';

import { f32 } from '@dark-star/schema';
import { component } from '@dark-star/entities';

import { system } from '../../src/system/system';
import { event } from '../../src/event/event';
import { ResourceDescriptor, resource } from '../../src/resource';
import { Time } from '../../src/world';
import { createWorkerWorld, createWorld, WorkerWorldBuilder, WorldBuilder } from '../../src/world/world-builder';

let created = 0;
const CounterResource = resource(() => {
	created++;
	return {};
});

describe('World builders', () => {
	it('dedupes resources and systems in the main builder', async () => {
		expect(CounterResource).toBeInstanceOf(ResourceDescriptor);
		expect(CounterResource.resolve).toBe(ResourceDescriptor.prototype.resolve);
		expect(CounterResource.mainThreadOnly).toBe(true);
		created = 0;
		const Position = component({ x: f32 });
		let runs = 0;
		const sys = system([], () => {
			runs++;
		});

		const builder = createWorld();
		builder.registerResource(CounterResource);
		builder.registerResource(CounterResource);
		builder.registerComponent(Position);
		builder.registerComponent(Position);
		builder.registerSystem(sys);
		builder.registerSystem(sys);

		const world = await builder.build();
		await world.tick(0);

		expect(created).toBe(1);
		expect(runs).toBe(1);

		await world.dispose();
	});

	it('indexes resources in worker worlds without creating main-thread resources', async () => {
		created = 0;
		const Position = component({ x: f32 });
		const Event = event({ amount: f32 });
		const sys = system([], () => {
		});

		const builder = createWorkerWorld();
		builder.useThreads(4, 'ignored');
		builder.registerResource(CounterResource);
		builder.registerThread({} as any);
		builder.registerComponent(Position);
		builder.registerComponent(Position);
		builder.registerSystem(sys);
		builder.registerSystem(sys);
		builder.registerEvent(Event);
		builder.registerEvent(Event);
		const startup = vi.fn();
		builder.onStartup([], startup);

		const world = await builder.build();
		expect(world.componentOrder).toHaveLength(4);
		expect(world.componentOrder).toContain(Time);
		expect(world.systemOrder.length).toBe(1);
		expect(world.eventOrder.length).toBe(1);
		expect(() => world.assertOrderCounts(1, 1, 1)).not.toThrow();
		expect(created).toBe(0);
		expect(startup).not.toHaveBeenCalled();

		world.dispose();
	});

	it('createWorld returns a main builder in the main thread', () => {
		const builder = createWorld();
		expect(builder).toBeInstanceOf(WorldBuilder);
	});

	it('createWorkerWorld returns a worker builder', () => {
		expect(createWorkerWorld()).toBeInstanceOf(WorkerWorldBuilder);
	});
});
