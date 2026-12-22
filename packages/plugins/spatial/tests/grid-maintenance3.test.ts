import { describe, expect, it } from 'vitest';
import { createWorld, Entity, EntityCommands, query, read } from '@dark-star/ecs';
import { Aabb3, Geometry3 } from '@dark-star/geometry3';

import { SpatialCategory, withSpatialPages, type Bounds3Columns, type SpatialBatches } from '../src';
import { GridLayer3 } from '../src/structures/packed-grid3/grid-layer3';
import { GRID_ROW_STRIDE, GridRegion3 } from '../src/structures/packed-grid3/grid-storage3';

const region = new GridRegion3({ minX: 0, minY: 0, minZ: 0, maxX: 63, maxY: 7, maxZ: 3 }, 1);

function page(pageId: number, count: number, mask?: number) {
	const minX = Float32Array.from({ length: count }, (_, i) => i % 60);
	const minY = Float32Array.from(minX, (_, i) => Math.floor(i / 60) % 8);
	const minZ = Float32Array.from(minX, (_, i) => Math.floor(i / 480) % 4);
	return {
		tableId: 1,
		pageId,
		count,
		entities: BigUint64Array.from(minX, (_, i) => BigInt(pageId * count + i + 1)),
		bounds: { minX, minY, minZ, maxX: minX.slice(), maxY: minY.slice(), maxZ: minZ.slice() },
		membershipRevision: 1,
		boundsRevision: 1,
		category: mask === undefined ? undefined : { mask: new Uint32Array(count).fill(mask) },
		categoryRevision: mask === undefined ? undefined : 1
	};
}

function fixture(pages = [page(0, 17_000), page(1, 17_000)], workers = 2) {
	const source: SpatialBatches<Bounds3Columns> = {
		pages: {
			get: (_, id) => pages[id],
			[Symbol.iterator]: () => pages[Symbol.iterator]()
		},
		[Symbol.iterator]: () => [][Symbol.iterator]()
	};
	const { main, worker, update } = mirrors(source, workers);

	const check = () => compare(main, source, workers, pages[0].count);
	return { main, worker, pages, update, check };
}

/** Run the same stages as the spatial systems, reversing job order on a worker mirror. */
function mirrors(source: SpatialBatches<Bounds3Columns>, workers: number, mirror = source) {
	const worker = new GridLayer3(mirror, 1, region, () => {});
	const main = new GridLayer3(source, 1, region, (change) =>
		worker.applyChanges(structuredClone(change))
	);
	main.init();

	function finish() {
		for (let job = main.collectCount - 1; job >= 0; job--) {
			worker.collect(job);
		}
		main.merge();
		for (let job = main.buildCount - 1; job >= 0; job--) {
			worker.build(job);
		}
	}

	function update() {
		main.prepare(workers);
		finish();
	}

	update();
	return { main, worker, update, finish };
}

function compare(main: GridLayer3, source: SpatialBatches<Bounds3Columns>, workers: number, boundary: number) {
	// A fresh layer always performs a full pack. Compare live slices and each
	// partition boundary independently of the placement of spare slots.
	const fresh = new GridLayer3(source, 1, region, () => {});
	fresh.init();
	fresh.prepare(workers);
	for (let i = 0; i < fresh.collectCount; i++) {
		fresh.collect(i);
	}
	fresh.merge();
	for (let i = 0; i < fresh.buildCount; i++) {
		fresh.build(i);
	}
	const first = main.ownerEnds(boundary);
	const expectedFirst = fresh.ownerEnds(boundary);
	for (let cell = 0; cell < region.count; cell++) {
		const start = main.offsets[cell];
		const ref = fresh.offsets[cell];
		if (
			main.ends[cell] - start !== fresh.ends[cell] - ref ||
			first[cell] - start !== expectedFirst[cell] - ref
		) {
			expect.fail('Incorrect partition sizes in cell ' + cell);
		}
		for (let i = 0; i < main.ends[cell] - start; i++) {
			if (main.packed[start + i] !== fresh.packed[ref + i]) {
				expect.fail('Incorrect handle or continuation bits in cell ' + cell);
			}
		}
	}
	expect(main.overflow.slice(0, main.overflowCount)).toEqual(
		fresh.overflow.slice(0, fresh.overflowCount)
	);
	expect(main.span).toEqual(fresh.span);
	fresh.dispose();
}

describe('PackedGrid3 maintenance', () => {
	it('checks moving query pages on workers without losing cold cells or category-only edits', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.registerComponent(SpatialCategory)
			.build();
		await world.execute([EntityCommands], (commands) => {
			for (let batch = 0; batch < 13; batch++) {
				commands.spawn(10_000, [Aabb3, SpatialCategory], (_, category) => {
					category.mask = 1;
				});
			}
		});
		const rows = query()
			.with(Aabb3, SpatialCategory)
			.select(Entity, read(Aabb3), read(SpatialCategory));
		const source = withSpatialPages(rows);
		const live = source.resolve(world);
		const { main, worker, update, finish } = mirrors(live, 2, source.resolve(world));
		expect(main.pageCount).toBeGreaterThan(256);
		expect(main.matchesAll(1)).toBe(true);
		const revision = main.pages.boundsRevisions[0];
		const ids = main.rows.ids;
		await world.execute([], () => {
			// Moving endpoints predict a full refresh, but most pages are unchanged.
			world.registry.setComponent(ids[0], Aabb3, { minX: 2, maxX: 2 });
			world.registry.setComponent(ids[main.count - 1], Aabb3, { minX: 3, maxX: 3 });
			world.registry.setComponent(ids[50_000], SpatialCategory, { mask: 2 });
		});
		main.prepare(2);
		expect(main.collectCount).toBe(2);
		expect(main.pages.boundsRevisions[0]).toBe(revision);
		finish();
		expect(main.pages.boundsRevisions[0]).toBeGreaterThan(revision);
		expect(main.changed).toBe(true);
		expect(worker.matchesAll(1)).toBe(false);
		expect(worker.rows.masks[50_000]).toBe(2);
		compare(main, live, 2, 65_000);

		// An overflow forces a full pack using counts retained from the partial refresh.
		await world.execute([], () => {
			world.registry.setComponent(ids[1], Aabb3, { minX: -1 });
		});
		update();
		expect(main.overflowCount).toBe(1);
		compare(main, live, 2, 65_000);
		update();
		expect(main.collectCount).toBe(0);
		expect(main.changed).toBe(false);
	});

	it('patches appended and removed box memberships, including recycled tail slots', () => {
		const last = page(1, 17_000, 1);
		const row = --last.count;
		const { main, worker, pages, update, check } = fixture([page(0, 17_200, 1), last]);
		const offsets = main.offsets.slice();
		last.category!.mask[row] = 2;
		const b = last.bounds;
		b.minX[row] = 61;
		b.maxX[row] = 62;
		b.minY[row] = b.minZ[row] = 0;
		b.maxY[row] = b.maxZ[row] = 1;
		for (const delta of [1, -1, 1]) {
			last.count += delta;
			last.membershipRevision++;
			update();
			expect(main.collectCount).toBe(1);
			expect(main.offsets).toEqual(offsets);
			expect(worker.matchesAll(1)).toBe(delta < 0);
			check();
		}

		// Dropping the whole final page leaves no dirty page for the removed rows.
		pages.push(page(2, 2, 1));
		update();
		check();
		pages.pop();
		update();
		expect(main.offsets).toEqual(offsets);
		check();
	});

	it('handles single-cell point pages that spread, cross the grid edge and compact again', () => {
		const points = page(0, 4_000);
		const b = points.bounds;
		b.maxX = b.minX.fill(5);
		b.maxY = b.minY.fill(0);
		b.maxZ = b.minZ.fill(0);
		const { main, update, check } = fixture([points]);
		expect(main.ends[5] - main.offsets[5]).toBe(points.count);
		b.minX[0] = 6;
		points.boundsRevision++;
		update();
		check();
		b.minX.fill(63);
		points.boundsRevision++;
		update();
		check();
		b.minX[--points.count] = 64;
		points.membershipRevision++;
		update();
		check();
		points.count++;
		points.membershipRevision++;
		update();
		expect(main.overflowCount).toBe(1);
		check();
		points.count--;
		points.membershipRevision++;
		update();
		expect(main.overflowCount).toBe(0);
		check();
	});

	it('keeps point slices ordered when four partitions repack in reverse and then patch', () => {
		const size = 25_000;
		const pages = Array.from({ length: 4 }, (_, index) => {
			const source = page(index, size);
			const b = source.bounds;
			b.maxX = b.minX.fill(0);
			b.maxY = b.minY.fill(0);
			b.maxZ = b.minZ.fill(0);
			// Give each partition a different contribution to a cell after the first.
			b.minX.fill(7, 0, index + 1);
			return source;
		});
		const { main, update } = fixture(pages, 4);
		const entries = () =>
			Array.from(main.packed.subarray(main.offsets[7], main.ends[7]), (entry) =>
				entry / GRID_ROW_STRIDE
			);
		expect(main.partitionCount).toBe(4);
		const second = [size, size + 1];
		const third = [2 * size, 2 * size + 1, 2 * size + 2];
		const fourth = [3 * size, 3 * size + 1, 3 * size + 2, 3 * size + 3];
		expect(entries()).toEqual([0, ...second, ...third, ...fourth]);

		// Change the layout while one page leaves the grid and another moves within it.
		pages[3].count--;
		pages[3].membershipRevision++;
		pages[0].bounds.minX[0] = -1;
		pages[1].bounds.minX[1] = 8;
		for (const source of pages) {
			source.boundsRevision++;
		}
		update();
		expect(main.overflowCount).toBe(1);
		expect(main.overflow[0]).toBe(0);
		expect(entries()).toEqual([second[0], ...third, ...fourth]);

		const starts = main.offsets.slice();
		pages[2].bounds.minX[1] = 8;
		pages[2].boundsRevision++;
		update();
		expect(main.offsets).toEqual(starts);
		expect(entries()).toEqual([second[0], third[0], third[2], ...fourth]);
		expect(main.ends[8] - main.offsets[8]).toBe(2);
	});

	it('publishes category summaries after mask edits and removal of the last page', () => {
		const highBit = 0x8000_0000;
		const { main, worker, pages, update } = fixture([
			page(0, 17_000, 1),
			page(1, 17_000, highBit)
		]);
		expect(worker.matchesAll(1)).toBe(false);
		expect(worker.matchesAll(highBit | 1)).toBe(true);

		const last = pages[1];
		last.category!.mask.fill(highBit | 1);
		last.categoryRevision = 2;
		update();
		expect(main.buildCount).toBe(0);
		expect(worker.matchesAll(1)).toBe(true);

		last.category!.mask[0] = 0;
		last.categoryRevision = 3;
		update();
		expect(worker.matchesAll(0xffff_ffff)).toBe(false);
		pages.pop();
		update();
		expect(worker.matchesAll(1)).toBe(true);
		expect(worker.matchesAll(highBit)).toBe(false);
	});

	it('patches both partitions in order and expands the envelope into empty cells', () => {
		const { main, pages, update, check } = fixture();
		const starts = main.offsets.slice();
		for (const p of pages) {
			const { bounds } = p;
			bounds.minX[0] = 62;
			bounds.maxX[0] = 63;
			bounds.maxY[0] = 1;
			bounds.maxZ[0] = 1;
			p.boundsRevision++;
		}
		update();
		expect(main.offsets).toEqual(starts);
		expect(main.extent[3]).toBe(63);
		check();

		// Move the minimum to a former continuation cell. Keep one partition
		// clean, then grow and shrink different axes around the same minimum.
		const a = pages[0];
		a.bounds.minX[0] = 63;
		a.boundsRevision++;
		update();
		check();
		a.bounds.maxY[0] = 2;
		a.bounds.maxZ[0] = 0;
		a.boundsRevision++;
		update();
		check();
		update();
		expect(main.buildCount).toBe(0);
	});

	it('matches a fresh pack through swaps, partial moves and changes across all three axes', () => {
		const { pages, update, check } = fixture();
		let seed = 7;
		const next = (limit: number) => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return Math.floor((seed / 2 ** 32) * limit);
		};
		for (let tick = 0; tick < 32; tick++) {
			for (const p of pages) {
				const b = p.bounds;
				// Exchange handles without changing the population of either cell.
				const first = tick % 2;
				b.minX[first] = b.maxX[first] = 1;
				b.minX[1 - first] = b.maxX[1 - first] = 0;
				for (let i = 0; i < 12; i++) {
					const row = 2 + next(96);
					b.minX[row] = next(60);
					b.minY[row] = next(5);
					b.minZ[row] = next(2);
					b.maxX[row] = b.minX[row] + next(4);
					b.maxY[row] = b.minY[row] + next(4);
					b.maxZ[row] = b.minZ[row] + next(3);
				}
				p.boundsRevision++;
			}
			update();
			check();
		}
	});

	it('preserves partial edits when a crowded cell, a full log or overflow forces a repack', () => {
		const { pages, update, check } = fixture();
		const [a, b] = pages;
		for (const count of [40, 1000, 1]) {
			a.bounds.minX[2]++;
			a.bounds.maxX[2]++;
			a.boundsRevision++;
			for (let i = 0; i < count; i++) {
				b.bounds.minX[i] = b.bounds.maxX[i] = count === 40 ? 0 : (i + count) % 60;
			}
			b.boundsRevision++;
			update();
			check();
		}
		for (const x of [-1, 1, 65, 0]) {
			a.bounds.minX[1] = a.bounds.maxX[1] = x;
			a.boundsRevision++;
			update();
			check();
		}
		b.count--;
		b.membershipRevision++;
		update();
		check();
		b.count++;
		b.membershipRevision++;
		update();
		check();
	});
});
