import { describe, expect, it } from 'vitest';

import { Registry } from '@dark-star/entities';

import type { World } from '../../src/world/world';
import type { WorldSync } from '../../src/world/world-sync';
import { WorldRevisions } from '../../src/world/world-revisions';
import { EventRegistry } from '../../src/event';
import { MainCommandBuffer } from '../../src/commands/command-buffer';
import { system } from '../../src/system/system';
import { LocalExecutor } from '../../src/system/executors/local-executor';
import { ResourceStore } from '../../src/resource/resource-store';

const createWorld = (): { world: World; sync: { commits: number } } => {
	const registry = new Registry();
	const commands = new MainCommandBuffer(registry);
	const events = new EventRegistry();
	const syncState = { commits: 0 };
	const sync: WorldSync = {
		hasPendingChanges: () => commands.length > 0,
		commit: () => {
			syncState.commits++;
			commands.apply();
		},
		dispose: () => {
		},
		[Symbol.dispose]: () => {
		}
	};

	const world = {
		registry,
		revisions: WorldRevisions.allocate(registry),
		queries: registry.queries,
		events,
		threads: { ecs: null } as any,
		systems: null as any,
		commands,
		sync,
		isDisposed: false,
		resources: new ResourceStore(),
		dispose: async () => {
		}
	} as World;

	return { world, sync: syncState };
};

describe('LocalExecutor', () => {
	it('commits before running systems and respects tick rates', async () => {
		const { world, sync } = createWorld();
		let runs = 0;
		const sys = system([], () => {
			runs++;
		}).rate(2);

		const executor = new LocalExecutor(world, [sys]);
		world.commands.spawn();
		await executor.run(0);
		await executor.run(0);

		expect(sync.commits).toBe(1);
		expect(runs).toBe(1);
	});
});
