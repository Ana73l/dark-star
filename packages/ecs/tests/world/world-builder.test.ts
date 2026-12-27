import { describe, expect, it, vi } from 'vitest';

import { f32 } from '@dark-star/schema';
import { component } from '@dark-star/entities';

import { Startup, system } from '../../src/system';
import { event } from '../../src/event/event';
import { plugin } from '../../src/plugin';
import type { Plugin } from '../../src/plugin';
import { ResourceDescriptor, resource } from '../../src/resource';
import { Time } from '../../src/world';
import { createWorkerWorld, createWorld, WorkerWorldBuilder, WorldBuilder } from '../../src/world/world-builder';

let created = 0;
const CounterResource = resource(() => {
	created++;
	return {};
});

describe('World builders', () => {
	it('runs plugin setups once per builder and snapshots their descriptors in addition order', async () => {
		const startup = vi.fn();
		const initialize = system([], startup);
		const childSetup = vi.fn((builder: WorldBuilder) => {
			builder.registerSystem(initialize, Startup);
		});
		const Child = plugin(childSetup).meta({ name: '@test/Child', displayName: 'Child' });
		expect(Child.meta({ description: 'Registers a startup system.' })).toBe(Child);
		const Parent = plugin((builder) => {
			builder.addPlugin(Child);
		});

		const builder = createWorld().addPlugin(Parent).addPlugin(Child).addPlugin(Parent);
		expect(childSetup).toHaveBeenCalledTimes(1);
		expect(startup).not.toHaveBeenCalled();

		const world = await builder.build();
		builder.addPlugin(plugin(() => {}));

		expect(world.plugins).toEqual([Parent, Child]);
		expect(world.plugins[1]).toBe(Child);
		expect(world.plugins[1]).toMatchObject({
			name: '@test/Child',
			displayName: 'Child',
			description: 'Registers a startup system.'
		});
		expect(Object.isFrozen(world.plugins)).toBe(true);
		expect(startup).toHaveBeenCalledTimes(1);
		await world.dispose();
	});

	it('requires a plugin descriptor', () => {
		const callback = vi.fn();
		expect(() => createWorld().addPlugin(callback as unknown as Plugin)).toThrow('plugin()');
		expect(callback).not.toHaveBeenCalled();
	});

	it('rejects a build after plugin setup fails mid-registration', async () => {
		const Position = component({ x: f32 });
		const Broken = plugin((builder) => {
			builder.registerComponent(Position);
			throw new Error('plugin setup failed');
		});
		const builder = createWorld();

		expect(() => builder.addPlugin(Broken)).toThrow('plugin setup failed');
		await expect(builder.build()).rejects.toThrow('Cannot build a world after plugin setup failed');
	});

	it('rejects asynchronous plugin setup and prevents building with partial registrations', async () => {
		const Position = component({ x: f32 });
		// @ts-expect-error Plugin setup must finish synchronously.
		const Async = plugin(async (builder) => {
			builder.registerComponent(Position);
			await Promise.resolve();
			throw new Error('asynchronous setup failed');
		});
		const builder = createWorld();

		expect(() => builder.addPlugin(Async)).toThrow('Register an asynchronous system in Startup');
		await expect(builder.build()).rejects.toThrow('Cannot build a world after plugin setup failed');
	});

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
		const initialize = system([], startup);
		builder.registerSystem(initialize, Startup);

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
