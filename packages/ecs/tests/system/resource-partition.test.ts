import { describe, expect, it } from 'vitest';
import { component, createWorld, f32, query, read, resource, system, write } from '@dark-star/ecs';

import { buildExecutionStages } from '../../src/system/system-schedule';

describe('Resource partitions', () => {
	it('binds an indexed region in a serial world and refreshes the collection each tick', async () => {
		const Grid = resource(() => ({ slabs: [{ value: 0 }, { value: 0 }] }), { mainThreadOnly: false });
		const Config = resource(() => 7, { mainThreadOnly: false });
		const Slabs = Grid.partition((grid) => grid.slabs);
		const update = system([read(Config), write(Slabs)], async (value, slab) => {
			await Promise.resolve();
			slab.value += value;
		}).parallel();
		const world = await createWorld().registerResource(Grid).registerResource(Config).registerSystem(update).build();
		try {
			const grid = world.resources.get(Grid);
			await world.tick();
			expect(grid.slabs).toEqual([{ value: 7 }, { value: 7 }]);
			const previous = grid.slabs;
			grid.slabs = [];
			await world.tick();
			grid.slabs = [{ value: 1 }];
			await world.tick();
			expect(grid.slabs).toEqual([{ value: 8 }]);
			expect(previous).toEqual([{ value: 7 }, { value: 7 }]);
		} finally {
			await world.dispose();
		}
	});

	it('schedules partition access against its registered parent resource', () => {
		const Grid = resource(() => ({ slabs: [1, 2], tiles: [3, 4] }), { mainThreadOnly: false });
		const Slabs = Grid.partition((grid) => grid.slabs);
		const Tiles = Grid.partition((grid) => grid.tiles);
		const reader = system([read(Grid)], () => {});
		const slabWriter = system([write(Slabs)], () => {}).parallel();
		const tileWriter = system([write(Tiles)], () => {}).parallel();
		const slabReader = system([read(Slabs)], () => {}).parallel();

		expect(buildExecutionStages([reader, slabReader])).toEqual([[0, 1]]);
		expect(buildExecutionStages([reader, slabWriter, tileWriter])).toEqual([[0], [1], [2]]);
	});

	it('rejects competing partition sources and access to writable storage outside the region', async () => {
		const Grid = resource(() => ({ slabs: [1, 2] }), { mainThreadOnly: false });
		const Output = resource(() => ({ value: 0 }), { mainThreadOnly: false });
		const Slabs = Grid.partition((grid) => grid.slabs);
		const Position = component({ x: f32 });
		const build = (step: ReturnType<typeof system>) => createWorld().registerResource(Grid).registerResource(Output)
			.registerComponent(Position).registerSystem(step).build();

		await expect(build(system([write(Slabs), read(Slabs)], () => {}).parallel())).rejects.toThrow('one partition source');
		await expect(build(query().with(Position).select(write(Position)).system([write(Slabs)], () => {}).parallel()))
			.rejects.toThrow('one partition source');
		await expect(build(system([write(Slabs), write(Output)], () => {}).parallel())).rejects.toThrow('stable inputs');
		await expect(build(system([write(Slabs), write(Output)], () => {}))).rejects.toThrow('stable inputs');
		await expect(build(system([write(Slabs), read(Grid)], () => {}).parallel())).rejects.toThrow('stable inputs');
	});
});
