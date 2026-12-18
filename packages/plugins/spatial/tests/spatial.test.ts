import { describe, expect, it } from 'vitest';
import { createWorld, Entity, NIL_ID, query, read, system, tag, write } from '@dark-star/ecs';
import type { EntityId } from '@dark-star/ecs';

import {
	RayResults, Spatial2, Spatial3, SpatialBounds2, SpatialBounds3, SpatialCategory,
	SpatialIndex2, SpatialIndex3, SpatialMask, SpatialResults, SpatialStatic, spatialIndex3
} from '../src';
import type { Bounds2Columns, Bounds3Columns, SpatialRows, SpatialStructure2, SpatialStructure3 } from '../src';

/**
 * Records the maintenance calls and row data supplied to a consumer implementation.
 */
class RecordingStructure<TBounds extends Bounds2Columns> implements SpatialStructure2<number>, SpatialStructure3<number> {
	public readonly calls: string[] = [];
	public readonly entries: { entity: EntityId; mask: number; stationary: boolean; minX: number }[] = [];
	public revision = 0;
	public collectPartitions: { collect(): void }[] = [];
	public buildPartitions: { build(): void }[] = [];

	constructor(public readonly rows: SpatialRows<TBounds>, public readonly options?: { label: string }) {}

	public get count(): number {
		return this.entries.length;
	}

	public init(): void {
		this.calls.push('init');
	}

	public prepare(): void {
		this.calls.push('prepare');
		this.entries.length = 0;
		this.collectPartitions = [
			{ collect: () => this.collect(false) },
			{ collect: () => this.collect(true) }
		];
	}

	public collect(stationary: boolean): void {
		this.calls.push(stationary ? 'stationary' : 'moving');
		for (const [count, entities, bounds, category] of stationary ? this.rows.stationary : this.rows.moving) {
			for (let row = 0; row < count; row++) {
				this.entries.push({
					entity: entities[row],
					mask: category?.mask[row] ?? SpatialMask.All,
					stationary,
					minX: bounds.minX[row]
				});
			}
		}
	}

	public merge(): void {
		this.calls.push('merge');
		this.buildPartitions = [{ build: () => { this.calls.push('build'); } }];
	}

	public finish(): void {
		this.calls.push('finish');
		this.revision++;
	}

	public drainChanges(): number | undefined {
		return undefined;
	}

	public applyChanges(revision: number): void {
		this.revision = revision;
	}

	public getEntity(handle: number): EntityId {
		return this.entries[handle]?.entity ?? NIL_ID;
	}

	public nearest(): EntityId {
		throw new Error('Unimplemented test query');
	}

	public queryRadius(): number {
		throw new Error('Unimplemented test query');
	}

	public queryAabb(): number {
		throw new Error('Unimplemented test query');
	}

	public queryFrustum(): number {
		throw new Error('Unimplemented test query');
	}

	public raycast(): boolean {
		throw new Error('Unimplemented test query');
	}

	public raycastAll(): number {
		throw new Error('Unimplemented test query');
	}
}

class RecordingStructure2 extends RecordingStructure<Bounds2Columns> {}
class RecordingStructure3 extends RecordingStructure<Bounds3Columns> {}

describe('Spatial indexes', () => {
	it('collects current 3D source rows and orders bounds updates before publication', async () => {
		const update = query()
			.with(SpatialBounds3)
			.select(write(SpatialBounds3))
			.system((rows) => {
				for (const [count, bounds] of rows) {
					for (let row = 0; row < count; row++) {
						bounds.minX[row]++;
					}
				}
			})
			.before(SpatialIndex3.prepare);
		const revisions: number[] = [];
		const observe = system([read(SpatialIndex3)], (index) => {
			revisions.push(index.revision);
		}).after(SpatialIndex3.rebuild);
		await using world = await createWorld()
			.registerSystem(observe)
			.addPlugin(Spatial3(RecordingStructure3, { label: 'default' }))
			.registerSystem(update)
			.build();
		const moving = world.registry.createEntity([SpatialBounds3]);
		const stationary = world.registry.createEntity([SpatialBounds3, SpatialStatic, SpatialCategory]);
		world.registry.attachComponent(stationary, SpatialCategory, { mask: 4 });
		const index = world.resources.get(SpatialIndex3) as RecordingStructure3;
		await world.tick();

		expect(index.options?.label).toBe('default');
		expect(index.entries).toEqual([
			{ entity: moving, mask: SpatialMask.All, stationary: false, minX: 1 },
			{ entity: stationary, mask: 4, stationary: true, minX: 1 }
		]);
		expect(index.calls).toEqual(['init', 'prepare', 'moving', 'stationary', 'merge', 'build', 'finish']);
		expect(revisions).toEqual([1]);

		await world.tick();
		expect(index.entries.map((entry) => entry.minX)).toEqual([2, 2]);
		expect(revisions).toEqual([1, 2]);
	});

	it('configures independent 2D and named 3D indexes in the same world', async () => {
		const Visible = tag();
		const first = spatialIndex3(RecordingStructure3, { label: 'first' });
		const visible = query().with(SpatialBounds3, Visible);
		const second = spatialIndex3(RecordingStructure3, { label: 'second' }, [
			visible.without(SpatialStatic).select(Entity, read(SpatialBounds3)),
			visible.with(SpatialStatic).select(Entity, read(SpatialBounds3))
		]);
		await using world = await createWorld()
			.registerComponent(Visible)
			.addPlugin(Spatial2(RecordingStructure2, { label: '2d' }))
			.addPlugin(Spatial3([first, second]))
			.build();
		const entity2 = world.registry.createEntity([SpatialBounds2]);
		const entity3 = world.registry.createEntity([SpatialBounds3, Visible]);
		world.registry.createEntity([SpatialBounds3]);
		await world.tick();

		expect(world.resources.get(SpatialIndex2).getEntity(0)).toBe(entity2);
		expect(world.resources.get(first).getEntity(0)).toBe(entity3);
		expect(world.resources.get(second).getEntity(0)).toBe(entity3);
		expect(world.resources.get(first).count).toBe(2);
		expect(world.resources.get(second).count).toBe(1);
		expect(world.resources.get(first)).not.toBe(world.resources.get(second));
		expect((world.resources.get(first) as RecordingStructure3).options?.label).toBe('first');
		expect((world.resources.get(second) as RecordingStructure3).options?.label).toBe('second');
		expect(first.systems[1].isParallel).toBe(true);
		expect(first.systems[3].isParallel).toBe(true);
		expect(first.prepare.canRunInWorker).toBe(false);
		expect(first.rebuild.canRunInWorker).toBe(false);
	});
});

describe('Spatial result buffers', () => {
	it('grows reusable handles and preserves only active entries', () => {
		const results = new SpatialResults(2);
		results.reset(7);
		results.count = 1;
		results.handles.set([19, 20]);
		const original = results.handles;
		results.reserve(2);
		expect(results.handles).toBe(original);
		results.reserve(3);
		expect(results.handles.length).toBeGreaterThanOrEqual(3);
		expect(results.handles[0]).toBe(19);
		expect(results.handles[1]).toBe(0);
		results.reset(8);
		expect(results.count).toBe(0);
		expect(results.revision).toBe(8);
	});

	it('preserves matching handle and distance entries when growing ray results', () => {
		const results = new RayResults(1);
		results.reset(3);
		results.count = 1;
		results.handles[0] = 15;
		results.distances[0] = 2.5;
		results.reserve(3);
		expect(results.handles.length).toBe(results.distances.length);
		expect(results.handles[0]).toBe(15);
		expect(results.distances[0]).toBe(2.5);
	});
});
