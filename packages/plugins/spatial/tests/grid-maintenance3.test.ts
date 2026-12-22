import { describe, expect, it } from 'vitest';

import type { SpatialBatches, Bounds3Columns } from '../src';
import { GridLayer3 } from '../src/structures/packed-grid3/grid-layer3';
import { GridRegion3 } from '../src/structures/packed-grid3/grid-storage3';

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

/** Run the same stages as the spatial systems, reversing job order on a worker mirror. */
function fixture(pages = [page(0, 17_000), page(1, 17_000)]) {
	const source: SpatialBatches<Bounds3Columns> = {
		pages: {
			get: (_, id) => pages[id],
			[Symbol.iterator]: () => pages[Symbol.iterator]()
		},
		[Symbol.iterator]: () => [][Symbol.iterator]()
	};
	const worker = new GridLayer3(source, 1, region, () => {});
	const main = new GridLayer3(source, 1, region, (change) =>
		worker.applyChanges(structuredClone(change))
	);
	main.init();

	function update() {
		main.prepare(2);
		for (let job = main.collectCount - 1; job >= 0; job--) {
			worker.collect(job);
		}
		main.merge();
		for (let job = main.buildCount - 1; job >= 0; job--) {
			worker.build(job);
		}
	}

	// A fresh layer always performs a full pack. Compare live slices and each
	// partition boundary independently of the placement of spare slots.
	function check() {
		const fresh = new GridLayer3(source, 1, region, () => {});
		fresh.init();
		fresh.prepare(2);
		for (let i = 0; i < fresh.collectCount; i++) {
			fresh.collect(i);
		}
		fresh.merge();
		for (let i = 0; i < fresh.buildCount; i++) {
			fresh.build(i);
		}
		const first = main.ownerEnds(17_000);
		const expectedFirst = fresh.ownerEnds(17_000);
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

	update();
	return { main, worker, pages, update, check };
}

describe('PackedGrid3 maintenance', () => {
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
