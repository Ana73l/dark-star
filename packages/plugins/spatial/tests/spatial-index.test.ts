import { describe, expect, it } from 'vitest';
import { createWorld, Entity, phase, query, read, system, tag, Tick, write } from '@dark-star/ecs';
import { Aabb2, Geometry2 } from '@dark-star/geometry2';
import { Aabb3, Geometry3 } from '@dark-star/geometry3';

import {
	Spatial2, Spatial3, SpatialCategory,
	SpatialIndex2, SpatialIndex3, SpatialMask, SpatialPhase, SpatialStatic, spatialIndex2, spatialIndex3
} from '../src';
import type { Bounds2Columns, Bounds3Columns, SpatialRows } from '../src';
import { RecordingStructure2, RecordingStructure3 } from './fixtures/recording-structure';

class ConfiguredStructure2 extends RecordingStructure2 {
	constructor(rows: SpatialRows<Bounds2Columns>, options: { label: string }) {
		super(rows, options);
	}
}

class ConfiguredStructure3 extends RecordingStructure3 {
	constructor(rows: SpatialRows<Bounds3Columns>, options: { label: string }) {
		super(rows, options);
	}
}

class AsyncStructure3 extends RecordingStructure3 {
	public override async prepare(): Promise<void> {
		await Promise.resolve();
		super.prepare();
	}
	public override async collect(stationary: boolean): Promise<void> {
		await Promise.resolve();
		super.collect(stationary);
	}
	public override async merge(): Promise<void> {
		await Promise.resolve();
		this.calls.push('merge');
		this.buildPartitions = [{ build: async () => {
			await Promise.resolve();
			this.calls.push('build');
		} }];
	}
	public override async finish(): Promise<void> {
		await Promise.resolve();
		super.finish();
	}
}

describe('Spatial indexes', () => {
	it('publishes 2D and 3D indexes before dependent queries within Tick', async () => {
		const Targeting = phase(Tick).after(SpatialPhase);
		const enemies = spatialIndex3(RecordingStructure3, { label: 'enemies' });
		const revisions: number[][] = [];
		const target = system([read(SpatialIndex2), read(enemies)], (map, actors) => {
			revisions.push([map.revision, actors.revision]);
		});
		await using world = await createWorld()
			.registerSystem(target, Targeting)
			.addPlugin(Geometry2)
			.addPlugin(Geometry3)
			.addPlugin(Spatial2(RecordingStructure2))
			.addPlugin(Spatial3([enemies]))
			.build();

		await world.tick();
		await world.tick();
		expect(revisions).toEqual([[1, 1], [2, 2]]);
	});

	it('collects current 3D source rows and orders bounds updates before publication', async () => {
		const update = query()
			.with(Aabb3)
			.select(write(Aabb3))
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
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(RecordingStructure3, { label: 'default' }))
			.registerSystem(update)
			.build();
		const moving = world.registry.createEntity([Aabb3]);
		const stationary = world.registry.createEntity([Aabb3, SpatialStatic, SpatialCategory]);
		world.registry.attachComponent(stationary, SpatialCategory, { mask: 4 });
		const index = world.resources.get(SpatialIndex3) as RecordingStructure3;
		expect(world.revisions.current).toBe(0);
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
		expect(world.revisions.current).toBe(0);
	});

	it('configures independent 2D and named 3D indexes in the same world', async () => {
		const Visible = tag();
		const first = spatialIndex3(RecordingStructure3, { label: 'first' });
		const visible = query().with(Aabb3, Visible);
		const second = spatialIndex3(RecordingStructure3, { label: 'second' }, [
			visible.without(SpatialStatic).select(Entity, read(Aabb3)),
			visible.with(SpatialStatic).select(Entity, read(Aabb3))
		]);
		await using world = await createWorld()
			.registerComponent(Visible)
			.addPlugin(Geometry2)
			.addPlugin(Spatial2(RecordingStructure2, { label: '2d' }))
			.addPlugin(Geometry3)
			.addPlugin(Spatial3([first, second]))
			.build();
		const entity2 = world.registry.createEntity([Aabb2]);
		const entity3 = world.registry.createEntity([Aabb3, Visible]);
		world.registry.createEntity([Aabb3]);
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

	it('executes only the active collection and build partitions', async () => {
		class IncrementalStructure extends ConfiguredStructure3 {
			public override prepare(): void {
				if (this.count === 0 && this.rows.moving[Symbol.iterator]().next().done && this.rows.stationary[Symbol.iterator]().next().done) {
					this.calls.push('prepare');
					this.collectPartitions = [];
					return;
				}
				super.prepare();
			}
			public override merge(): void {
				if (this.collectPartitions.length === 0) {
					this.calls.push('merge');
					this.buildPartitions = [];
					return;
				}
				super.merge();
			}
			public override finish(): void {
				if (this.buildPartitions.length === 0) {
					this.calls.push('finish');
					return;
				}
				super.finish();
			}
		}
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(IncrementalStructure, { label: 'required' }))
			.build();
		const index = world.resources.get(SpatialIndex3) as RecordingStructure3;
		await world.tick();
		expect(index.calls.splice(0)).toEqual(['init', 'prepare', 'merge', 'finish']);
		expect(index.revision).toBe(0);
		const entity = world.registry.createEntity([Aabb3]);
		await world.tick();
		expect(index.calls.splice(0)).toEqual(['prepare', 'moving', 'stationary', 'merge', 'build', 'finish']);
		expect(index.revision).toBe(1);
		expect(index.getEntity(0)).toBe(entity);
		world.registry.destroyEntity(entity);
		await world.tick();
		expect(index.calls.splice(0)).toEqual(['prepare', 'moving', 'stationary', 'merge', 'build', 'finish']);
		expect(index.revision).toBe(2);
		expect(index.count).toBe(0);
		await world.tick();
		expect(index.calls.splice(0)).toEqual(['prepare', 'merge', 'finish']);
		expect(index.revision).toBe(2);
	});

	it('supports required constructor options and named indexes without options', async () => {
		const first = spatialIndex2(ConfiguredStructure2, { label: 'required' });
		const second = spatialIndex3(RecordingStructure3);
		await using world = await createWorld()
			.addPlugin(Geometry2)
			.addPlugin(Spatial2([first]))
			.addPlugin(Geometry3)
			.addPlugin(Spatial3([second]))
			.build();
		expect((world.resources.get(first) as RecordingStructure2).options?.label).toBe('required');
		expect((world.resources.get(second) as RecordingStructure3).options).toBeUndefined();
	});

	it('awaits asynchronous maintenance stages in dependency order', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(AsyncStructure3))
			.build();
		const index = world.resources.get(SpatialIndex3) as AsyncStructure3;
		const expected = ['prepare', 'moving', 'stationary', 'merge', 'build', 'finish'];
		index.calls.length = 0;
		await world.tick();
		expect(index.calls.splice(0)).toEqual(expected);
	});
});
