import { describe, expect, it } from 'vitest';

import { Registry } from '@dark-star/entities';

import type { World } from '../../src/world/world';
import { WorldRevisions } from '../../src/world/world-revisions';
import { EventRegistry } from '../../src/event';
import { MainCommandBuffer } from '../../src/commands/command-buffer';
import { system } from '../../src/system/system';
import { Executor } from '../../src/system/executors/executor';
import { ResourceStore } from '../../src/resource/resource-store';

class TestExecutor extends Executor {
	public runs = 0;

	public async run(deltaTime: number = 0): Promise<void> {
		if (this.shouldRun(0, deltaTime)) {
			const result = this.execute(0);
			if (result instanceof Promise) {
				await result;
			}
			this.runs++;
		}
	}

	public canRun(deltaTime: number): boolean {
		return this.shouldRun(0, deltaTime);
	}
}

const createWorld = (): World => {
	const registry = new Registry();
	const commands = new MainCommandBuffer(registry);
	const events = new EventRegistry();
	return {
		registry,
		revisions: WorldRevisions.allocate(registry),
		queries: registry.queries,
		events,
		threads: { ecs: null } as any,
		systems: null as any,
		commands,
		sync: null as any,
		isDisposed: false,
		resources: new ResourceStore(),
		dispose: async () => {
		}
	} as World;
};

describe('Executor core', () => {
	it('honors enable, disable, pause, and resume', async () => {
		const world = createWorld();
		const sys = system([], () => {
		});
		const executor = new TestExecutor(world, [sys]);

		executor.disable(sys);
		await executor.run(0);
		expect(executor.runs).toBe(0);

		executor.enable(sys);
		executor.pause(sys);
		await executor.run(0);
		expect(executor.runs).toBe(0);

		executor.resume(sys);
		await executor.run(0);
		expect(executor.runs).toBe(1);
	});

	it('applies interval and rate gating', async () => {
		const world = createWorld();
		const intervalSys = system([], () => {
		}).interval(0.5);
		const executor = new TestExecutor(world, [intervalSys]);

		await executor.run(0.1);
		await executor.run(0.2);
		expect(executor.runs).toBe(0);
		await executor.run(0.2);
		expect(executor.runs).toBe(1);

		const rateSys = system([], () => {
		}).rate(2);
		const rateExecutor = new TestExecutor(world, [rateSys]);
		await rateExecutor.run(0);
		await rateExecutor.run(0);
		expect(rateExecutor.runs).toBe(1);
	});

	it('resets tick state on disable and enable', async () => {
		const world = createWorld();
		let runs = 0;
		const sys = system([], () => {
			runs++;
		}).rate(3);

		const executor = new TestExecutor(world, [sys]);
		await executor.run(0);
		await executor.run(0);
		expect(runs).toBe(0);

		executor.disable(sys);
		executor.enable(sys);

		await executor.run(0);
		await executor.run(0);
		await executor.run(0);
		expect(runs).toBe(1);
	});
});
