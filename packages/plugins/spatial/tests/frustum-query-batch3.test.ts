import { describe, expect, it } from 'vitest';
import { createWorld, read, resource, system, write } from '@dark-star/ecs';
import { Geometry3 } from '@dark-star/geometry3';

import {
	FrustumPages3,
	FrustumQueryBatch3,
	PackedGrid3,
	Spatial3,
	SpatialIndex3,
	type Bounds3Columns,
	type FrustumView3,
	type SpatialBatches
} from '../src';
import { RecordingStructure3 } from './fixtures/recording-structure';

const view = (x: number, mask = 0xffff_ffff, padding = 0): FrustumView3 => ({
	planes: [
		1, 0, 0, 0, -1, 0, 0, x,
		0, 1, 0, 1, 0, -1, 0, 2,
		0, 0, 1, 1, 0, 0, -1, 2
	],
	mask,
	padding
});

function page(tableId: number, pageId: number, count: number) {
	const minX = Float32Array.from({ length: count }, (_, i) => i % 64);
	const minY = new Float32Array(count);
	const minZ = new Float32Array(count);
	// The first row overflows the region, and a box crosses a cell boundary.
	minX[0] = -0.5;
	const maxX = minX.slice();
	maxX[0] = 1;
	maxX[1] = 2.5;
	const base = tableId * 1_000_000 + pageId * 100_000;
	return {
		tableId,
		pageId,
		count,
		entities: BigUint64Array.from(minX, (_, i) => BigInt(base + i)),
		bounds: { minX, minY, minZ, maxX, maxY: minY, maxZ: minZ },
		membershipRevision: 1,
		boundsRevision: 1,
		category: { mask: Uint32Array.from(minX, (_, i) => (i % 2 ? 1 : 2)) },
		categoryRevision: 1
	};
}

type Page = ReturnType<typeof page>;

function source(pages: Page[]): SpatialBatches<Bounds3Columns> {
	return {
		pages: {
			get: (_, id) => pages[id],
			[Symbol.iterator]: () => pages[Symbol.iterator]()
		},
		[Symbol.iterator]: () => [][Symbol.iterator]()
	};
}

function fixture(size: number) {
	const moving = [page(1, 0, size), page(1, 1, size)];
	const stationary = [page(2, 0, size), page(2, 1, size)];
	const rows = { moving: source(moving), stationary: source(stationary) };
	const options = {
		bounds: { minX: 0, minY: 0, minZ: 0, maxX: 65, maxY: 1, maxZ: 1 },
		cellSize: 1
	};
	const grid = new PackedGrid3(rows, options);
	const worker = new PackedGrid3(rows, options);
	const batch = new FrustumQueryBatch3();
	const mirror = new FrustumQueryBatch3();

	function publish(workers = 2) {
		grid.prepare(workers);
		for (let i = 0; i < grid.collectPartitions.length; i++) {
			grid.collectPartitions.at(i)!.collect();
		}
		grid.merge();
		for (let i = 0; i < grid.buildPartitions.length; i++) {
			grid.buildPartitions.at(i)!.build();
		}
		grid.finish();
		const changes = grid.drainChanges();
		if (changes) {
			worker.applyChanges(structuredClone(changes));
		}
	}

	function check(views: FrustumView3[], jobs: number) {
		batch.prepare(grid, views);
		const changes = batch.drainChanges();
		if (changes) {
			mirror.applyChanges(structuredClone(changes));
		}
		expect(batch.partitions.length).toBe(jobs);
		expect(mirror.partitions.length).toBe(jobs);
		expect(mirror.partitions.at(jobs)).toBeUndefined();
		for (let i = jobs - 1; i >= 0; i--) {
			mirror.partitions.at(i)!.query(worker);
		}
		batch.finish();
		for (const [i, { planes, padding, mask }] of views.entries()) {
			const ref = new FrustumPages3(grid).query(planes, padding, mask);
			const actual = batch.result(i);
			expect(actual.revision).toBe(grid.revision);
			expect(actual.count).toBe(ref.count);
			expect(actual.rowCount).toBe(ref.rowCount);
			for (const key of ['tableIds', 'pageIds', 'membershipRevisions', 'wholePages', 'offsets', 'rows'] as const) {
				const length = key === 'rows' ? ref.rowCount : ref.count + Number(key === 'offsets');
				expect(actual[key].subarray(0, length).every((value, j) => value === ref[key][j])).toBe(true);
			}
			for (const p of [...moving, ...stationary]) {
				const { tableId, pageId, count, membershipRevision } = p;
				expect(actual.findPage(tableId, pageId, count, membershipRevision, padding))
					.toBe(ref.findPage(tableId, pageId, count, membershipRevision, padding));
				expect(actual.findPage(tableId, pageId, count, membershipRevision + 1)).toBeUndefined();
				expect(actual.findPage(tableId, pageId, count, membershipRevision, (padding ?? 0) + 1)).toBeUndefined();
			}
		}
	}

	grid.init();
	publish();
	return { check, moving, stationary, batch, grid, publish };
}

describe('FrustumQueryBatch3', () => {
	it('supports an ordinary page-query backend through the same ECS pipeline', async () => {
		const views = [view(5, 2, 1)];
		const visibility = resource(() => new FrustumQueryBatch3(), { mainThreadOnly: false });
		const ranges = visibility.partition((batch) => batch.partitions);
		const prepare = system([read(SpatialIndex3), write(visibility)], (index, batch) => {
			batch.prepare(index, views);
		})
			.forceOnMainThread()
			.after(SpatialIndex3.rebuild);
		const query = system([write(ranges), read(SpatialIndex3)], (range, index) => {
			range.query(index);
		})
			.parallel()
			.after(prepare);
		const finish = system([write(visibility)], (batch) => {
			batch.finish();
		})
			.forceOnMainThread()
			.after(query);

		const world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(RecordingStructure3, { label: 'custom' }))
			.registerResource(visibility)
			.registerSystem(prepare)
			.registerSystem(query)
			.registerSystem(finish)
			.build();
		try {
			const index = world.resources.get(SpatialIndex3);
			const batch = world.resources.get(visibility);
			const calls: number[] = [];
			const original = index.queryFrustumPages.bind(index);
			index.queryFrustumPages = (planes, mask, out) => {
				calls.push(planes[7], mask!);
				const result = original(planes, mask, out);
				result.coverPage?.(1, 0, 7, 1);
				return result;
			};

			await world.tick();
			expect(calls).toEqual([6, 2]);
			expect(batch.partitions.length).toBe(0);
			expect(batch.result(0).findPage(1, 0, 7, 1, 1)).toBe(-1);
			expect(batch.result(0).findPage(1, 0, 7, 1, 2)).toBeUndefined();
			expect(batch.result(0).revision).toBe(index.revision);
		} finally {
			await world.dispose();
		}
	});

	it('isolates non-word-aligned ranges, overflow and camera results across updates', () => {
		const { check, moving, stationary, publish, batch } = fixture(65_539);
		const a = view(15);
		const b = view(30, 2, 1);
		check([a], 4);
		check([a, b], 4);
		check([a, b], 0);
		moving[1].bounds.minX[48] = moving[1].bounds.maxX[48] = 2;
		moving[1].boundsRevision++;
		publish();
		check([a, b], 4);
		check([], 0);
		expect(() => batch.result(0)).toThrow('view');
		stationary[0].category.mask[48] = 1;
		stationary[0].categoryRevision++;
		publish();
		publish();
		check([a, b], 4);
		check([view(15, 1), view(30, 2, 2)], 8);
		check([view(15, 0), view(100, 0xffff_ffff, 1)], 0);
		stationary.length = 0;
		publish();
		check([a], 2);
		publish(1);
		check([a], 0);
		batch.dispose();
		check([a], 0);
	});

	it('uses cells for a narrow view with scattered boundary rows and pages for a broad view', () => {
		const size = 65_536;
		const { batch, moving, stationary, check, publish } = fixture(size);
		stationary.length = 0;
		moving.push(page(1, 2, size));
		for (const source of moving.slice(1)) {
			source.bounds.minX.fill(44);
			source.bounds.maxX.fill(44);
			source.boundsRevision++;
		}
		publish();

		// Two thirds of the rows miss at page granularity. The remaining page
		// spans the grid, but only one row in 64 intersects the narrow view.
		check([view(0)], 2);
		const hits = batch.result(0);
		expect(hits.rowCount).toBe(size / 64);
		expect(hits.rows.subarray(0, hits.rowCount).every((row, i) => row === i * 64)).toBe(true);
		expect(hits.findPage(1, 1, size, 1)).toBe(-1);
		check([view(0)], 0);

		// The same partial page now accompanies two entirely visible pages.
		check([view(45)], 0);
		expect(batch.result(0).wholePages.subarray(0, 3)).toEqual(Uint8Array.of(0, 1, 1));
	});

	it('handles small views locally and rejects stale publications and invalid parameters', () => {
		const { batch, grid, moving, check, publish } = fixture(33);
		const views = [view(1), view(50), view(100), view(-10), view(18, 1, 1), view(11, 2)];
		check(views, 0);
		moving[0].bounds.minX[19] = moving[0].bounds.maxX[19] = 0;
		moving[0].boundsRevision++;
		publish();
		check(views, 0);
		expect(() => batch.prepare(grid, [view(10, 1, -1)])).toThrow('padding');
		expect(() => batch.prepare(grid, [{ planes: [] }])).toThrow('planes');
		batch.prepare(grid, [view(15)]);
		expect(() => batch.result(0)).toThrow('Finish');
		moving[0].membershipRevision++;
		publish();
		expect(() => batch.finish()).toThrow('stable');
		check([view(15)], 0);
	});
});
