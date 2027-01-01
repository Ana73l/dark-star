import { describe, expect, it, vi } from 'vitest';

import { f32 } from '@dark-star/schema';
import { EntityIndexPage, Registry, component } from '@dark-star/entities';

import { CommandStream } from '../../src/commands/command-stream';
import { MainCommandBuffer } from '../../src/commands/command-buffer';
import { EventRegistry } from '../../src/event/event-registry';
import { ResourceStore } from '../../src/resource/resource-store';
import type { World } from '../../src/world/world';
import { WorldRevisions } from '../../src/world/world-revisions';
import { PooledWorldSync, LocalWorldSync } from '../../src/world/world-sync';

class MockThreadPool {
	public readonly calls: { method: string; args: unknown[] }[] = [];
	public readonly allCalls: { method: string; args: unknown[] }[] = [];

	all(method: string, args: unknown[] = []): Promise<unknown[]> {
		this.allCalls.push({ method, args });
		if (method === 'drainCommands') {
			return Promise.resolve(args.length === 0 ? [] : []);
		}
		return Promise.resolve([]);
	}

	dispose(): void {
	}
}

const createWorld = (registry: Registry, pool: MockThreadPool | null): World => {
	const commands = new MainCommandBuffer(registry);
	const events = new EventRegistry();
	return {
		registry,
		revisions: WorldRevisions.allocate(registry),
		queries: registry.queries,
		events,
		threads: { ecs: pool } as any,
		systems: null as any,
		commands,
		sync: null as any,
		isBusy: false,
		isDisposed: false,
		resources: new ResourceStore(),
		tick: async () => {},
		execute: vi.fn(),
		onAfterTick: vi.fn(),
		onDispose: vi.fn(),
		dispose: async () => {
		},
		[Symbol.asyncDispose]: async () => {}
	};
};

describe('World synchronizers', () => {
	it('single-thread synchronizer flushes commands', () => {
		const registry = new Registry();
		const world = createWorld(registry, null);
		const sync = new LocalWorldSync(world, new ResourceStore());

		const commands = world.commands as MainCommandBuffer;
		commands.spawn();
		expect(sync.hasPendingChanges()).toBe(true);
		sync.commit();
		expect(commands.length).toBe(0);
	});

	it('multithreaded synchronizer ingests worker commands and sync payloads', async () => {
		const registry = new Registry({ useSharedBuffer: true, trackChanges: true });
		const Position = component({ x: f32 });
		registry.registerComponent(Position);

		const expectedTables: Array<{ id: number; type: BigInt64Array; pageCapacity: number; pageBufferSize: number; columnLayout: any[] }> = [];
		const expectedPages: Array<{ tableId: number; pageId: number; buffer: ArrayBufferLike }> = [];
		const expectedEntityIndexPages: ArrayBufferLike[] = [];

		registry.onTableCreated.subscribe((table) => {
			expectedTables.push({
				id: table.id,
				type: table.type,
				pageCapacity: table.pageCapacity,
				pageBufferSize: table.pageBufferSize,
				columnLayout: table.columnLayout.map((entry) => ({
					componentId: entry.componentId,
					byteOffset: entry.byteOffset,
					dataComponentId: registry.getComponentId(entry.component)
				}))
			});
		});
		registry.onTablePageCreated.subscribe(([tableId, page]) => {
			expectedPages.push({ tableId, pageId: page.id, buffer: page.buffer });
		});
		registry.onEntityIndexPageCreated.subscribe((page) => {
			expectedEntityIndexPages.push(page.buffer);
		});

		const pool = new MockThreadPool();
		const world = createWorld(registry, pool);
		world.revisions.enable();
		const sync = new PooledWorldSync(world, new ResourceStore());
		const existingTable = registry.getEntityTable(registry.getComponentId(Position));
		const initial = sync.takePayload();
		expect(initial.createdTables?.map((table) => table.id)).toContain(existingTable?.id);
		expect(initial.createdTablePages?.map((page) => page.buffer)).toContain(existingTable?.pages[0].buffer);
		expect(initial.createdEntityIndexPages).toHaveLength(1);

		let entityPageBuffer: ArrayBufferLike | null = null;
		registry.onEntityIndexPageCreated.subscribe((page) => {
			entityPageBuffer = page.buffer;
		});

		const seed = registry.createEntity([Position]);
		registry.setComponent(seed, Position, { x: 1 });
		expect(world.revisions.capture()).toBe(1);

		const stream = new CommandStream();
		const temp = stream.spawn();
		stream.attach(temp, Position, { x: 3 });
		stream.attach(seed, Position, { x: 4 });
		const buffers = stream.encode(registry);

		let syncPayload: any = null;
		pool.all = (method, args = []): Promise<unknown[]> => {
			pool.allCalls.push({ method, args });
			if (method === 'drainCommands') {
				return Promise.resolve([buffers]);
			}
			if (method === 'sync') {
				syncPayload = args[0];
			}
			return Promise.resolve([]);
		};

		const manualPage = EntityIndexPage.allocate(1, true);
		registry.onEntityIndexPageCreated.notify(manualPage);

		expect(sync.hasPendingChanges()).toBe(true);

		await sync.commit();

		const table = registry.getEntityTable(seed)!;
		const column = registry.getComponentColumnIndex(registry.getComponentId(Position), table.id);
		expect(world.revisions.current).toBe(2);
		expect(table.pages[0].getChangeRevision(0)).toBe(2);
		expect(table.pages[0].getChangeRevision(column)).toBe(2);
		expect(registry.getComponent(seed, Position, true)?.x).toBe(4);

		expect(pool.allCalls.some((call) => call.method === 'drainCommands')).toBe(true);
		const syncCall = pool.allCalls.find((call) => call.method === 'sync');
		expect(syncCall).toBeTruthy();

		const payload = syncPayload ?? {};
		expect(payload.createdTables?.length ?? 0).toBe(expectedTables.length);
		expect(payload.createdTablePages?.length ?? 0).toBe(expectedPages.length);
		expect(payload.createdEntityIndexPages?.length ?? 0).toBe(expectedEntityIndexPages.length);

		for (const table of expectedTables) {
			const entry = payload.createdTables.find((item: any) => item.id === table.id);
			expect(entry).toBeTruthy();
			expect(Array.from(entry.type)).toEqual(Array.from(table.type));
			expect(entry.pageCapacity).toBe(table.pageCapacity);
			expect(entry.pageBufferSize).toBe(table.pageBufferSize);
			expect(entry.columnLayout).toEqual(table.columnLayout);
		}

		for (const page of expectedPages) {
			const entry = payload.createdTablePages.find((item: any) => item.tableId === page.tableId && item.pageId === page.pageId);
			expect(entry).toBeTruthy();
			expect(entry.buffer).toBe(page.buffer);
		}

		for (const buffer of expectedEntityIndexPages) {
			expect(payload.createdEntityIndexPages).toContain(buffer);
		}
	});
});
