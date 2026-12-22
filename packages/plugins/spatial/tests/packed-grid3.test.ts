import { describe, expect, it } from 'vitest';
import { createWorld, Entity, NIL_ID, query, read } from '@dark-star/ecs';
import { Aabb3, Geometry3 } from '@dark-star/geometry3';
import type { EntityId } from '@dark-star/ecs';

import {
	FrustumPages3,
	PackedGrid3,
	Spatial3,
	SpatialCategory,
	SpatialIndex3,
	SpatialMask,
	SpatialStatic,
	SpatialPageResultBuffer,
	SpatialPairResultBuffer,
	SpatialResultBuffer,
	classifyFrustumBounds,
	filterFrustumSpheres,
	sphereInFrustum
} from '../src';
import type { Bounds3, Bounds3Columns, SpatialBatches, SpatialPage } from '../src';
import {
	gridCapacity,
	gridMemberships,
	gridRow,
	GRID_ROW_STRIDE
} from '../src/structures/packed-grid3/grid-storage3';

const box = (x: number, y: number, z: number, width = 0): Bounds3 => ({
	minX: x,
	minY: y,
	minZ: z,
	maxX: x + width,
	maxY: y + width,
	maxZ: z + width
});
const overlaps = (a: Bounds3, b: Bounds3): boolean =>
	a.minX <= b.maxX &&
	a.maxX >= b.minX &&
	a.minY <= b.maxY &&
	a.maxY >= b.minY &&
	a.minZ <= b.maxZ &&
	a.maxZ >= b.minZ;
const ids = (grid: PackedGrid3, result: SpatialResultBuffer): EntityId[] =>
	Array.from(result.handles.subarray(0, result.count), (handle) => grid.getEntity(handle)).sort();
const aabbRows = query()
	.with(Aabb3)
	.select(Entity, read(Aabb3));
const pageIds = (
	selected: ReturnType<typeof aabbRows.resolve>,
	result: SpatialPageResultBuffer
): EntityId[] => {
	const found: EntityId[] = [];
	for (let i = 0; i < result.count; i++) {
		const batch = selected.getPage(
			result.tableIds[i],
			result.pageIds[i],
			result.membershipRevisions[i]
		)!;
		if (result.wholePages[i]) {
			for (let row = 0; row < batch[0]; row++) {
				found.push(batch[1][row]);
			}
		} else {
			for (let row = result.offsets[i]; row < result.offsets[i + 1]; row++) {
				found.push(batch[1][result.rows[row]]);
			}
		}
	}
	return found;
};
const distance = (bounds: Bounds3, x: number, y: number, z: number): number =>
	Math.hypot(
		Math.max(0, bounds.minX - x, x - bounds.maxX),
		Math.max(0, bounds.minY - y, y - bounds.maxY),
		Math.max(0, bounds.minZ - z, z - bounds.maxZ)
	);
const planesOf = (bounds: Bounds3): number[] => [
	1,
	0,
	0,
	-bounds.minX,
	-1,
	0,
	0,
	bounds.maxX,
	0,
	1,
	0,
	-bounds.minY,
	0,
	-1,
	0,
	bounds.maxY,
	0,
	0,
	1,
	-bounds.minZ,
	0,
	0,
	-1,
	bounds.maxZ
];

const publishGrid = (grid: PackedGrid3, workers = 1): void => {
	grid.prepare(workers);
	for (let i = 0; i < grid.collectPartitions.length; i++) {
		grid.collectPartitions.at(i)!.collect();
	}
	grid.merge();
	for (let i = 0; i < grid.buildPartitions.length; i++) {
		grid.buildPartitions.at(i)!.build();
	}
	grid.finish();
};

describe('PackedGrid3', () => {
	it('leaves room for spawns without exceeding the row limit', () => {
		const capacity = gridCapacity(1_000_000);
		expect(capacity).toBeGreaterThan(1_000_000);
		expect(capacity).toBeLessThan(1_050_000);
		expect(gridCapacity(capacity + 1, capacity)).toBe(capacity * 2);
		expect(gridCapacity(0x7fff_ffff)).toBe(0x7fff_ffff);
		expect(() => gridCapacity(0x8000_0000)).toThrow('capacity');
	});

	it('preserves every axis flag at both the compact and wide row limits', () => {
		for (const count of [2 ** 29, 2 ** 29 + 1, 0x7fff_ffff]) {
			const packed = gridMemberships(8, count);
			expect(packed.BYTES_PER_ELEMENT).toBe(count <= 2 ** 29 ? 4 : 8);
			for (let flags = 0; flags < 8; flags++) {
				packed[flags] = (count - 1) * GRID_ROW_STRIDE + flags;
				expect(gridRow(packed[flags])).toBe(count - 1);
				expect(packed[flags] & 7).toBe(flags);
			}
		}
	});

	// Twelve rows leave spare capacity for the new page. Sixty-four force row growth.
	it.each([12, 64])(
		'retains %i points when a page of double-precision boxes is added',
		(count) => {
			const x = Float32Array.from({ length: count }, (_, i) => i);
			const y = new Float32Array(x.length);
			const z = new Float32Array(x.length);
			const points = {
				tableId: 1,
				pageId: 0,
				count: x.length,
				entities: BigUint64Array.from(x, (i) => BigInt(i + 1)),
				bounds: { minX: x, minY: y, minZ: z, maxX: x, maxY: y, maxZ: z },
				membershipRevision: 1,
				boundsRevision: 1,
				categoryRevision: undefined
			};
			const pages: SpatialPage<Bounds3Columns>[] = [points];
			const moving: SpatialBatches<Bounds3Columns> = {
				pages: {
					get layoutRevision() {
						return pages.length;
					},
					get: (_, pageId) => pages[pageId],
					[Symbol.iterator]: () => pages[Symbol.iterator]()
				},
				[Symbol.iterator]: () => {
					throw new Error('Expected page access');
				}
			};
			const options = { cellSize: 1, bounds: { ...box(0, 0, 0, 3), maxX: 63 } };
			const main = new PackedGrid3({ moving, stationary: [] }, options);
			const worker = new PackedGrid3({ moving, stationary: [] }, options);
			const sync = () => {
				const changes = main.drainChanges();
				if (changes) {
					worker.applyChanges(structuredClone(changes));
				}
			};
			const update = () => {
				main.prepare();
				sync();
				for (let i = 0; i < worker.collectPartitions.length; i++) {
					worker.collectPartitions.at(i)!.collect();
				}
				main.merge();
				sync();
				for (let i = 0; i < worker.buildPartitions.length; i++) {
					worker.buildPartitions.at(i)!.build();
				}
				main.finish();
			};
			main.init();
			update();
			x[5] = 5.5;
			expect(main.nearest(5, 0, 0, 0)).toBe(6n);
			points.boundsRevision++;
			update();
			expect(main.buildPartitions.length).toBe(0);
			expect(main.nearest(5.5, 0, 0, 0)).toBe(6n);
			x[6] = -1;
			points.boundsRevision++;
			update();
			expect(worker.nearest(-1, 0, 0, 0)).toBe(7n);
			pages.push({
				...points,
				pageId: 1,
				count: 1,
				entities: [100n],
				bounds: {
					minX: [2],
					minY: [0],
					minZ: [0],
					maxX: [4.000000001],
					maxY: [1],
					maxZ: [1]
				}
			});
			update();
			expect(main.nearest(4.000000001, 1, 1, 0)).toBe(100n);
			expect(worker.nearest(4.000000002, 1, 1, 0)).toBe(NIL_ID);
			expect(ids(main, main.queryAabb(box(3, 0, 0)))).toEqual([100n, 4n]);
			expect(worker.nearest(5.5, 0, 0, 0)).toBe(6n);
			pages.pop();
			update();
			expect(main.nearest(4.000000001, 1, 1, 0)).toBe(NIL_ID);
			expect(worker.nearest(-1, 0, 0, 0)).toBe(7n);
			worker.dispose();
			main.dispose();
		}
	);

	it.each([
		[NaN, NaN],
		[Infinity, Infinity],
		[-Infinity, -Infinity],
		[-Infinity, 0],
		[0, Infinity],
		[2, 1]
	])('rejects invalid page coordinates [%s, %s]', (lower, upper) => {
		const x = [0, lower, 1],
			y = [0, 0, 0],
			z = [0, 0, 0];
		const maxX = Object.is(lower, upper) ? x : [0, upper, 1];
		const moving: SpatialBatches<Bounds3Columns> = [
			[3, [1n, 2n, 3n], { minX: x, minY: y, minZ: z, maxX, maxY: y, maxZ: z }]
		];
		const grid = new PackedGrid3(
			{ moving, stationary: [] },
			{ cellSize: 2, bounds: box(0, 0, 0, 8) }
		);
		grid.init();
		grid.prepare();
		expect(() => grid.collectPartitions.at(0)!.collect()).toThrow(
			'Invalid indexed spatial bounds'
		);
		grid.dispose();
	});

	it('keeps fractional cell boundaries exact for points and boxes', () => {
		// 0.3 / 0.1 rounds below 3, while 0.3 * 10 is exactly 3.
		const x = Float64Array.from({ length: 64 }, (_, i) => (i - 32) / 10);
		const y = new Float64Array(x.length);
		const entities = BigUint64Array.from(x, (_, i) => BigInt(i + 1));
		for (const maxX of [x, x.slice()]) {
			const moving: SpatialBatches<Bounds3Columns> = [
				[x.length, entities, { minX: x, maxX, minY: y, maxY: y, minZ: y, maxZ: y }]
			];
			const grid = new PackedGrid3(
				{ moving, stationary: [] },
				{ cellSize: 0.1, bounds: { ...box(-4, 0, 0), maxX: 4 } }
			);
			grid.init();
			try {
				publishGrid(grid);
				for (let i = 0; i < x.length; i++) {
					expect(ids(grid, grid.queryAabb(box(x[i], 0, 0)))).toEqual([entities[i]]);
				}
			} finally {
				grid.dispose();
			}
		}
	});

	it('rebuilds point memberships when a page leaves and reenters the grid', () => {
		const x = Float64Array.from({ length: 64 }, (_, i) => i - 32);
		const y = new Float64Array(x.length);
		const entities = BigUint64Array.from(x, (_, i) => BigInt(i + 1));
		const moving: SpatialBatches<Bounds3Columns> = [
			[x.length, entities, { minX: x, maxX: x, minY: y, maxY: y, minZ: y, maxZ: y }]
		];
		const grid = new PackedGrid3(
			{ moving, stationary: [] },
			{ cellSize: 1, bounds: { ...box(-32, 0, 0), maxX: 31 } }
		);
		grid.init();
		try {
			publishGrid(grid);
			// Two opposite moves must not cancel out when detecting changed cells.
			[x[0], x[63]] = [x[63], x[0]];
			publishGrid(grid);
			expect(ids(grid, grid.queryAabb(box(-32, 0, 0)))).toEqual([64n]);
			expect(ids(grid, grid.queryAabb(box(31, 0, 0)))).toEqual([1n]);
			for (const target of [2 ** 32 + 31, -(2 ** 32) - 32, -31]) {
				x[0] = target;
				publishGrid(grid);
				expect(ids(grid, grid.queryAabb(box(target, 0, 0)))).toEqual(
					target === -31 ? [1n, 2n] : [1n]
				);
				expect(grid.queryAabb(box(31, 0, 0)).count).toBe(0);
			}
		} finally {
			grid.dispose();
		}
	});

	it('keeps current bounds, categories and membership across partition updates', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(PackedGrid3, { cellSize: 4, bounds: box(-32, -32, -32, 96) }))
			.build();
		const grid = world.resources.get(SpatialIndex3) as PackedGrid3;
		const { registry } = world;
		const moving = registry.createEntity([Aabb3, SpatialCategory]);
		const fixed = registry.createEntity([Aabb3, SpatialStatic]);
		registry.setComponent(moving, Aabb3, box(-2, 0, 0, 1));
		registry.setComponent(moving, SpatialCategory, { mask: 1 });
		registry.setComponent(fixed, Aabb3, box(20, 0, 0, 1));
		await world.tick();
		expect(grid.count).toBe(2);
		expect(grid.getEntity(-1)).toBe(NIL_ID);
		expect(grid.getEntity(2)).toBe(NIL_ID);
		expect(grid.nearest(0, 0, 0, 2)).toBe(moving);
		const revision = grid.revision;
		await world.tick();
		expect(grid.revision).toBe(revision);
		expect(grid.collectPartitions.length).toBe(0);
		expect(grid.buildPartitions.length).toBe(0);

		registry.setComponent(moving, Aabb3, box(-1.5, 0, 0, 0.5));
		await world.tick();
		expect(grid.revision).toBeGreaterThan(revision);
		expect(grid.collectPartitions.length).toBe(1);
		expect(grid.buildPartitions.length).toBe(0);
		expect(grid.nearest(-1, 0, 0, 0)).toBe(moving);
		registry.setComponent(moving, SpatialCategory, { mask: 2 });
		await world.tick();
		expect(grid.nearest(-1, 0, 0, 0, 1)).toBe(NIL_ID);
		expect(grid.nearest(-1, 0, 0, 0, 2)).toBe(moving);
		expect(grid.buildPartitions.length).toBe(0);

		registry.setComponent(moving, Aabb3, box(20, 0, 0, 1));
		await world.tick();
		expect(grid.buildPartitions.length).toBe(1);
		expect(grid.queryOverlaps().count).toBe(1);
		registry.attachComponent(moving, SpatialStatic);
		await world.tick();
		expect(grid.queryOverlaps().count).toBe(0);
		expect(grid.queryOverlaps({ includeStaticPairs: true }).count).toBe(1);
		registry.destroyEntity(fixed);
		registry.destroyEntity(moving);
		await world.tick();
		expect(grid.count).toBe(0);
		expect(grid.queryAabb(box(-100, -100, -100, 200)).count).toBe(0);
	});

	it('refreshes filtered cells on workers after category, membership and bounds changes', () => {
		const count = 80;
		const mask = new Uint32Array(count);
		const highBit = 0x8000_0000;
		const x = Float32Array.from({ length: count }, (_, row) => row % 10);
		const maxX = x.slice();
		const y = new Float32Array(count);
		const page = {
			tableId: 1,
			pageId: 0,
			count,
			entities: Array.from({ length: count }, (_, row) => BigInt(row + 1)),
			bounds: { minX: x, minY: y, minZ: y, maxX, maxY: y, maxZ: y },
			category: { mask },
			membershipRevision: 1,
			boundsRevision: 1,
			categoryRevision: 1
		};
		const moving: SpatialBatches<Bounds3Columns> = {
			pages: {
				layoutRevision: 1,
				get: () => page,
				[Symbol.iterator]: () => [page][Symbol.iterator]()
			},
			[Symbol.iterator]: () => [][Symbol.iterator]()
		};
		const source = { moving, stationary: [] };
		const options = { cellSize: 1, bounds: { ...box(0, 0, 0), maxX: 9 } };
		const main = new PackedGrid3(source, options);
		const worker = new PackedGrid3(source, options);
		const update = () => {
			publishGrid(main);
			const changes = main.drainChanges();
			if (changes) {
				worker.applyChanges(structuredClone(changes));
			}
		};
		main.init();
		try {
			update();
			for (const grid of [main, worker]) {
				expect(grid.nearest(9, 0, 0, 1, highBit)).toBe(NIL_ID);
				expect(grid.queryRadius(3, 0, 0, 1, 1).count).toBe(0);
				expect(grid.queryOverlaps({ mask: 1 }).count).toBe(0);
			}
			// A category-only publication must invalidate cached empty cells without repacking.
			mask[9] = highBit;
			mask[3] = 1;
			page.categoryRevision++;
			update();
			expect(main.buildPartitions.length).toBe(0);
			for (const grid of [main, worker]) {
				expect(grid.nearest(9, 0, 0, 1, highBit)).toBe(10n);
				expect(ids(grid, grid.queryRadius(3, 0, 0, 1, 1))).toEqual([4n]);
				expect(grid.queryAabb(box(6, 0, 0), highBit).count).toBe(0);
			}
			// The same box now covers cells on both sides of a block boundary.
			x[9] = 6;
			page.boundsRevision++;
			update();
			expect(ids(worker, worker.queryAabb(box(6, 0, 0), highBit))).toEqual([10n]);
			expect(ids(worker, worker.queryRadius(8, 0, 0, 1, highBit))).toEqual([10n]);
			const ray = {
				originX: 8,
				originY: 0,
				originZ: 0,
				directionX: -1,
				directionY: 0,
				directionZ: 0,
				maxDistance: 8
			};
			expect(ids(worker, worker.raycastAll(ray, highBit))).toEqual([10n]);
			expect(ids(worker, worker.raycastAll(ray, 1))).toEqual([4n]);
			expect(worker.raycast(ray, 2)).toBeUndefined();

			mask[9] = 0;
			mask[7] = highBit;
			page.entities[7] = 123n;
			page.membershipRevision++;
			update();
			expect(worker.nearest(9, 0, 0, 1, highBit)).toBe(NIL_ID);
			expect(worker.nearest(7, 0, 0, 1, highBit)).toBe(123n);

			// The last point has seven peers. Disabling that row removes those
			// seven pairs even when the query accepts every category.
			mask.fill(1);
			page.categoryRevision++;
			update();
			const pairs = worker.queryOverlaps().count;
			expect(pairs).toBe(worker.queryOverlaps({ mask: 1 }).count);
			expect(worker.queryRadius(9, 0, 0, 0, 1).count).toBe(8);
			mask[count - 1] = 0;
			page.categoryRevision++;
			update();
			expect(worker.queryOverlaps().count).toBe(pairs - 7);
			expect(worker.queryOverlaps({ mask: 1 }).count).toBe(pairs - 7);
		} finally {
			worker.dispose();
			main.dispose();
		}
	});

	it('agrees with direct AABB, sphere, frustum and overlap-pair tests across a varied scene', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(PackedGrid3, { cellSize: 3, bounds: box(-24, -24, -24, 72) }))
			.build();
		const grid = world.resources.get(SpatialIndex3) as PackedGrid3;
		const entries: { id: EntityId; bounds: Bounds3; mask: number; stationary: boolean }[] = [];
		let seed = 7843;
		const random = () => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return seed / 2 ** 32;
		};
		for (let i = 0; i < 180; i++) {
			const stationary = i % 4 === 0;
			const bounds = box(
				Math.floor(random() * 40) - 20,
				Math.floor(random() * 40) - 20,
				Math.floor(random() * 40) - 20,
				i % 25 === 0 ? 24 : Math.floor(random() * 6)
			);
			const mask = i % 7 === 0 ? 0 : 1 << (i % 3);
			const id = world.registry.createEntity(
				stationary
					? [Aabb3, SpatialCategory, SpatialStatic]
					: [Aabb3, SpatialCategory]
			);
			world.registry.setComponent(id, Aabb3, bounds);
			world.registry.setComponent(id, SpatialCategory, { mask });
			entries.push({ id, bounds, mask, stationary });
		}
		await world.tick();
		for (let i = 0; i < 25; i++) {
			const x = Math.floor(random() * 50) - 25;
			const y = Math.floor(random() * 50) - 25;
			const z = Math.floor(random() * 50) - 25;
			const radius = i % 2 === 0 ? 4 : 22;
			const mask = i % 3 === 0 ? 7 : 1 << (i % 3);
			const bounds = box(x - radius, y - radius, z - radius, 2 * radius);
			const expected = entries
				.filter((entry) => entry.mask & mask && overlaps(entry.bounds, bounds))
				.map((entry) => entry.id)
				.sort();
			expect(ids(grid, grid.queryAabb(bounds, mask))).toEqual(expected);
			expect(ids(grid, grid.queryFrustum(planesOf(bounds), mask))).toEqual(expected);
			const nearby = entries.filter(
				(entry) => entry.mask & mask && distance(entry.bounds, x, y, z) <= radius
			);
			expect(ids(grid, grid.queryRadius(x, y, z, radius, mask))).toEqual(
				nearby.map((entry) => entry.id).sort()
			);
			const nearest = grid.nearest(x, y, z, radius, mask);
			if (nearby.length) {
				expect(
					distance(entries.find((entry) => entry.id === nearest)!.bounds, x, y, z)
				).toBeCloseTo(Math.min(...nearby.map((entry) => distance(entry.bounds, x, y, z))));
			} else {
				expect(nearest).toBe(NIL_ID);
			}
		}
		const key = (a: EntityId, b: EntityId): string => (a < b ? `${a}/${b}` : `${b}/${a}`);
		const expectedPairs: string[] = [];
		for (let a = 0; a < entries.length; a++) {
			for (let b = a + 1; b < entries.length; b++) {
				const first = entries[a],
					second = entries[b];
				if (
					first.mask & 7 &&
					second.mask & 7 &&
					(!first.stationary || !second.stationary) &&
					overlaps(first.bounds, second.bounds)
				) {
					expectedPairs.push(key(first.id, second.id));
				}
			}
		}
		const actual: string[] = [];
		const pairBuffer = new SpatialPairResultBuffer();
		for (let start = 0; start < grid.count; start += 19) {
			const pairs = grid.queryOverlaps(
				{ startHandle: start, endHandle: start + 19, mask: 7 },
				pairBuffer
			);
			for (let i = 0; i < pairs.count; i++) {
				expect(pairs.first[i]).toBeLessThan(pairs.second[i]);
				actual.push(key(grid.getEntity(pairs.first[i]), grid.getEntity(pairs.second[i])));
			}
		}
		expect(actual.sort()).toEqual(expectedPairs.sort());
		expect(grid.queryOverlaps({ startHandle: grid.count + 10 }).count).toBe(0);

		// Exercise the cell traversal, including diagonal and grazing rays.
		for (let i = 0; i < 40; i++) {
			const origin = [random() * 60 - 30, random() * 60 - 30, random() * 60 - 30];
			const vector = [random() - 0.5, random() - 0.5, random() - 0.5];
			const length = Math.hypot(...vector);
			const direction = vector.map((value) => value / length);
			const ray = {
				originX: origin[0],
				originY: origin[1],
				originZ: origin[2],
				directionX: direction[0],
				directionY: direction[1],
				directionZ: direction[2],
				maxDistance: 70
			};
			const hits = entries
				.filter(({ bounds, mask }) => {
					if (!mask) {
						return false;
					}
					const lower = [bounds.minX, bounds.minY, bounds.minZ];
					const upper = [bounds.maxX, bounds.maxY, bounds.maxZ];
					let near = 0,
						far = ray.maxDistance;
					for (let axis = 0; axis < 3; axis++) {
						const a = (lower[axis] - origin[axis]) / direction[axis];
						const b = (upper[axis] - origin[axis]) / direction[axis];
						near = Math.max(near, Math.min(a, b));
						far = Math.min(far, Math.max(a, b));
					}
					return near <= far;
				})
				.map(({ id }) => id)
				.sort();
			expect(ids(grid, grid.raycastAll(ray))).toEqual(hits);
		}
	});

	it('returns compressed page results and rejects stale page membership', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(PackedGrid3, { cellSize: 2, bounds: box(-2, -2, -2, 32) }))
			.build();
		const grid = world.resources.get(SpatialIndex3) as PackedGrid3;
		const entities = Array.from({ length: 20 }, (_, i) => {
			const id = world.registry.createEntity([Aabb3]);
			world.registry.setComponent(id, Aabb3, box(i, 0, 0));
			return id;
		});
		await world.tick();
		const selected = aabbRows.resolve(world);
		const whole = grid.queryFrustumPages(
			planesOf(box(-1, -1, -1, 30)),
			undefined,
			new SpatialPageResultBuffer()
		);
		expect(whole.rowCount).toBe(0);
		expect(Array.from(whole.wholePages.subarray(0, whole.count))).toEqual([1]);
		const collect = (result: SpatialPageResultBuffer) => pageIds(selected, result).sort();
		const bounds = box(3, -1, -1, 5);
		expect(collect(grid.queryAabbPages(bounds))).toEqual(ids(grid, grid.queryAabb(bounds)));
		expect(collect(grid.queryRadiusPages(6, 0, 0, 2))).toEqual(
			ids(grid, grid.queryRadius(6, 0, 0, 2))
		);
		expect(collect(grid.queryFrustumPages(planesOf(bounds)))).toEqual(
			ids(grid, grid.queryFrustum(planesOf(bounds)))
		);
		world.registry.destroyEntity(entities[0]);
		expect(
			selected.getPage(whole.tableIds[0], whole.pageIds[0], whole.membershipRevisions[0])
		).toBeUndefined();
	});

	it('handles ray boundaries, both directions, oversized boxes and compressed batch queries', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(
				Spatial3(PackedGrid3, {
					cellSize: 1,
					bounds: { minX: -64, minY: -8, minZ: -8, maxX: 64, maxY: 8, maxZ: 8 }
				})
			)
			.build();
		const grid = world.resources.get(SpatialIndex3) as PackedGrid3;
		const expected: EntityId[] = [];
		for (let i = 0; i < 100; i++) {
			const id = world.registry.createEntity([Aabb3]);
			world.registry.setComponent(
				id,
				Aabb3,
				box(i - 50, i % 2 === 0 ? 0 : 5, 0, 0.5)
			);
			if (i % 2 === 0) {
				expected.push(id);
			}
		}
		const oversized = world.registry.createEntity([Aabb3, SpatialStatic]);
		world.registry.setComponent(oversized, Aabb3, box(-80, -10, -10, 100));
		expected.push(oversized);
		await world.tick();
		const ray = {
			originX: -100,
			originY: 0,
			originZ: 0,
			directionX: 1,
			directionY: 0,
			directionZ: 0,
			maxDistance: 200
		};
		expect(ids(grid, grid.raycastAll(ray))).toEqual(expected.sort());
		expect(grid.getEntity(grid.raycast(ray)!.handle)).toBe(oversized);
		expect(grid.raycast(ray)!.distance).toBeCloseTo(20);
		expect(ids(grid, grid.raycastAll({ ...ray, originX: 100, directionX: -1 }))).toEqual(
			expected.sort()
		);
		expect(grid.raycast({ ...ray, maxDistance: 1 })).toBeUndefined();
		const searches = { x: [-80, 10, 500], y: [0, 0, 500], z: [0, 0, 500], radius: [2, 2, 1] };
		const nearest = grid.nearestBatch(3, searches, undefined, new BigUint64Array(3));
		const result = grid.queryRadii(3, searches);
		const retained = new SpatialResultBuffer();
		for (let row = 0; row < 3; row++) {
			const actual = Array.from(
				result.handles.subarray(result.offsets[row], result.offsets[row + 1])
			).sort();
			const single = grid.queryRadius(
				searches.x[row],
				searches.y[row],
				searches.z[row],
				searches.radius[row],
				undefined,
				retained
			);
			expect(actual).toEqual(Array.from(single.handles.subarray(0, single.count)).sort());
			expect(nearest[row]).toBe(
				grid.nearest(
					searches.x[row],
					searches.y[row],
					searches.z[row],
					searches.radius[row]
				)
			);
		}
		const queryBounds = {
			minX: [-60, 500],
			minY: [0, 0],
			minZ: [0, 0],
			maxX: [60, 501],
			maxY: [0, 1],
			maxZ: [0, 1]
		};
		const batches = grid.queryAabbs(2, queryBounds);
		expect(batches.offsets[1]).toBe(expected.length);
		expect(batches.offsets[2]).toBe(expected.length);
	});

	it('keeps corner hits unique as a layer gains and loses multi-cell bounds', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(
				Spatial3(PackedGrid3, {
					cellSize: 1,
					bounds: { ...box(0, 0, 0, 39), maxZ: 2 }
				})
			)
			.build();
		const grid = world.resources.get(SpatialIndex3) as PackedGrid3;
		const { registry } = world;
		// Each point lies on a simultaneous X/Y crossing. The last is outside the grid.
		const points = Array.from({ length: 41 }, (_, i) => {
			const id = registry.createEntity([Aabb3]);
			registry.setComponent(id, Aabb3, box(i, 39 - i, 0));
			return id;
		});
		const ray = {
			originX: 0,
			originY: 39,
			originZ: 0,
			directionX: Math.SQRT1_2,
			directionY: -Math.SQRT1_2,
			directionZ: 0,
			maxDistance: 100
		};
		const point = box(20, 19, 0);
		const spanning = box(19, 18, 0, 2);
		for (const bounds of [point, spanning, point, spanning]) {
			registry.setComponent(points[20], Aabb3, bounds);
			await world.tick();
			expect(ids(grid, grid.raycastAll(ray))).toEqual([...points].sort());
			expect(grid.getEntity(grid.raycast(ray)!.handle)).toBe(points[0]);
			expect(ids(grid, grid.raycastAll({ ...ray, maxDistance: 0 }))).toEqual([points[0]]);
		}
	});

	it('restricts overlap owners across partition boundaries while retaining later partners', () => {
		// Two batches per layer exceed the 32,768-row threshold for parallel packing.
		const size = 20_000;
		const x = Float32Array.from({ length: size }, (_, i) => i);
		const zero = new Float32Array(size);
		const bounds = { minX: x, maxX: x, minY: zero, maxY: zero, minZ: zero, maxZ: zero };
		const mask = new Uint32Array(size);
		const selected = [0, 9_999, 10_000, size - 1];
		for (const row of selected) {
			mask[row] = 1;
		}
		const batch = (index: number) =>
			[
				size,
				BigUint64Array.from(x, (i) => BigInt(index * size + i + 1)),
				bounds,
				{ mask }
			] as const;
		const grid = new PackedGrid3(
			{ moving: [batch(0), batch(1)], stationary: [batch(2), batch(3)] },
			{ cellSize: 1, bounds: { ...box(0, 0, 0), maxX: size - 1 } }
		);
		// Each selected cell has one owner candidate from each of the four batches.
		const expected: number[][] = [];
		for (const row of selected) {
			for (let a = 0; a < 4; a++) {
				for (let b = a + 1; b < 4; b++) {
					expected.push([a * size + row, b * size + row]);
				}
			}
		}
		grid.init();
		try {
			for (const [workers, builds] of [
				[2, 4],
				[2, 0],
				[1, 2],
				[2, 4]
			]) {
				publishGrid(grid, workers);
				expect(grid.buildPartitions.length).toBe(builds);
				for (const [startHandle, endHandle] of [
					[0, size],
					[size, 2 * size],
					[2 * size, 3 * size],
					[10_000, 30_000],
					[30_000, 50_000]
				]) {
					const pairs = grid.queryOverlaps({
						startHandle,
						endHandle,
						includeStaticPairs: true,
						mask: 1
					});
					const actual = Array.from({ length: pairs.count }, (_, i) => [
						pairs.first[i],
						pairs.second[i]
					]);
					expect(actual.sort()).toEqual(
						expected.filter(([a]) => a >= startHandle && a < endHandle).sort()
					);
				}
			}
		} finally {
			grid.dispose();
		}
	});

	it('emits every cross-layer and multi-cell overlap exactly once across owner ranges', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(PackedGrid3, { cellSize: 4, bounds: box(-8, -8, -8, 16) }))
			.build();
		const grid = world.resources.get(SpatialIndex3) as PackedGrid3;
		const entries = new Map<EntityId, { bounds: Bounds3; mask: number; stationary: boolean }>();
		for (let i = 0; i < 240; i++) {
			const stationary = i % 3 === 0;
			const bounds = box(
				((i * 3) % 17) - 8,
				((i * 7) % 19) - 9,
				((i * 13) % 15) - 7,
				[0, 1, 5, 24][i % 4]
			);
			const mask = i % 11 === 0 ? 0 : 1 << (i % 2);
			const id = world.registry.createEntity(
				stationary
					? [Aabb3, SpatialCategory, SpatialStatic]
					: [Aabb3, SpatialCategory]
			);
			world.registry.setComponent(id, Aabb3, bounds);
			world.registry.setComponent(id, SpatialCategory, { mask });
			entries.set(id, { bounds, mask, stationary });
		}
		await world.tick();
		for (const includeStaticPairs of [false, true]) {
			for (const mask of [1, 3]) {
				const expected: string[] = [];
				for (let a = 0; a < grid.count; a++) {
					const left = entries.get(grid.getEntity(a))!;
					for (let b = a + 1; b < grid.count; b++) {
						const right = entries.get(grid.getEntity(b))!;
						if (
							left.mask & mask &&
							right.mask & mask &&
							(includeStaticPairs || !left.stationary || !right.stationary) &&
							overlaps(left.bounds, right.bounds)
						) {
							expected.push(`${a}/${b}`);
						}
					}
				}
				for (const range of [grid.count, 90, 17]) {
					const actual: string[] = [];
					for (let start = 0; start < grid.count; start += range) {
						const pairs = grid.queryOverlaps({
							startHandle: start,
							endHandle: start + range,
							mask,
							includeStaticPairs
						});
						for (let i = 0; i < pairs.count; i++) {
							actual.push(`${pairs.first[i]}/${pairs.second[i]}`);
						}
					}
					expect(actual.sort()).toEqual(expected.sort());
				}
			}
		}
	});

	it('preserves the full six-bit cell span and transitions to overflow at 65 cells', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(
				Spatial3(PackedGrid3, {
					cellSize: 1,
					bounds: { minX: 0, minY: 0, minZ: 0, maxX: 100, maxY: 0, maxZ: 0 }
				})
			)
			.build();
		const grid = world.resources.get(SpatialIndex3) as PackedGrid3;
		const id = world.registry.createEntity([Aabb3]);
		for (const maxX of [63, 64, 63, 0]) {
			world.registry.setComponent(id, Aabb3, { ...box(0, 0, 0), maxX });
			await world.tick();
			expect(grid.nearest(maxX, 0, 0, 0)).toBe(id);
			expect(grid.nearest(maxX + 1, 0, 0, 0)).toBe(NIL_ID);
			expect(ids(grid, grid.queryAabb({ ...box(0, 0, 0), maxX: 100 }))).toEqual([id]);
		}
	});

	it('supports custom non-page sources with full numeric precision', () => {
		const bounds: Bounds3Columns = {
			minX: [1.000000001, 9e199, 5e199],
			maxX: [1.000000001, 9e199, 5e199],
			minY: [0, 9e199, 0],
			maxY: [0, 9e199, 0],
			minZ: [0, 0, 0],
			maxZ: [0, 0, 0]
		};
		const moving: SpatialBatches<Bounds3Columns> = [[3, [1n, 2n, 3n], bounds]];
		const grid = new PackedGrid3(
			{ moving, stationary: [] },
			{ cellSize: 1, bounds: box(-2, -2, -2, 4) }
		);
		grid.init();
		publishGrid(grid);
		expect(grid.queryAabb(box(1, 0, 0)).count).toBe(0);
		expect(grid.queryAabb(box(1.000000001, 0, 0)).count).toBe(1);
		expect(ids(grid, grid.queryRadius(0, 0, 0, 1e200))).toEqual([1n, 3n]);
		expect(grid.nearest(0, 0, 0, Infinity)).toBe(1n);
		expect(() => grid.queryAabbPages(box(0, 0, 0, 3))).toThrow('page-aware');
		grid.dispose();
		expect(grid.count).toBe(0);
	});

	it('keeps tangencies and compacts only spheres inside the remaining frustum planes', () => {
		const planes = planesOf(box(-1, -1, -1, 2));
		const positions = { x: [-2, 1.25, 0, 0], y: [0, 0, 1.5, 0], z: [0, 0, 0, 0] };
		const rows = new Uint32Array(4);
		const mask = classifyFrustumBounds(planes, [-3, -1, -1, 2, 2, 1]);
		expect(filterFrustumSpheres(planes, mask, positions, 0.25, 4, rows)).toBe(2);
		expect([...rows.slice(0, 2)]).toEqual([1, 3]);
		expect(sphereInFrustum(planes, mask, 1.25, 0, 0, 0.25)).toBe(true);
		expect(sphereInFrustum(planes, mask, 1.25, 0, 0, 0.2)).toBe(false);

		const outside = classifyFrustumBounds(planes, [2, 2, 2, 3, 3, 3]);
		expect(filterFrustumSpheres(planes, outside, positions, 0.25, 4, rows)).toBe(0);
		expect(sphereInFrustum(planes, outside, 2, 2, 2, 0)).toBe(false);
		const inside = classifyFrustumBounds(planes, [-1, -1, -1, 1, 1, 1]);
		expect(filterFrustumSpheres(planes, inside, positions, 0.25, 4, rows)).toBe(4);
		expect([...rows]).toEqual([0, 1, 2, 3]);
	});

	it('distinguishes a frustum miss from an uncovered, stale or undersized page query', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(PackedGrid3, { cellSize: 2, bounds: box(0, 0, 0, 8) }))
			.build();
		const { registry } = world;
		const grid = world.resources.get(SpatialIndex3);
		const moving = registry.createEntity([Aabb3, SpatialCategory]);
		registry.setComponent(moving, Aabb3, box(3, 1, 1));
		registry.setComponent(moving, SpatialCategory, { mask: 1 });
		const stationary = registry.createEntity([Aabb3, SpatialStatic]);
		registry.setComponent(stationary, Aabb3, box(1, 1, 1));
		await world.tick();

		using hits = new FrustumPages3(grid);
		const planes = planesOf(box(0, 0, 0, 2));
		hits.query(planes, 1);
		expect(hits.count).toBe(2);
		const [table, other] = hits.tableIds;
		const [page, otherPage] = hits.pageIds;
		const [revision, otherRevision] = hits.membershipRevisions;
		expect(hits.findPage(table, page, 1, revision, 1)).toBe(0);
		expect(hits.findPage(table, page, 1, revision, 2)).toBeUndefined();
		expect(hits.findPage(table, page, 1, revision + 1)).toBeUndefined();
		expect(hits.findPage(table, page, 2, revision)).toBeUndefined();
		expect(hits.findPage(table, page + 1, 1, revision)).toBeUndefined();

		// The stationary hit now occupies the moving page's former result slot.
		hits.query(planes);
		expect(hits.findPage(table, page, 1, revision)).toBe(-1);
		expect(hits.findPage(other, otherPage, 1, otherRevision)).toBe(0);
		hits.query(planesOf(box(6, 6, 6, 1)));
		expect(hits.count).toBe(0);
		expect(hits.findPage(other, otherPage, 1, otherRevision)).toBe(-1);

		registry.setComponent(moving, SpatialCategory, { mask: 0 });
		await world.tick();
		hits.query(planes, 1);
		expect(hits.findPage(table, page, 1, revision)).toBeUndefined();
		hits.reset(grid.revision);
		expect(hits.findPage(other, otherPage, 1, otherRevision)).toBeUndefined();
		expect(() => hits.query(planes, -1)).toThrow('padding');
		expect(() => hits.query([])).toThrow('planes');
	});

	it('accepts a fully visible page with disjoint categories without allocating row storage', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(PackedGrid3, { cellSize: 2, bounds: box(0, 0, 0, 8) }))
			.build();
		const grid = world.resources.get(SpatialIndex3) as PackedGrid3;
		const { registry } = world;
		const highBit = 0x8000_0000;
		const entities = [1, highBit, 2].map((mask, row) => {
			const id = registry.createEntity([Aabb3, SpatialCategory]);
			registry.setComponent(id, Aabb3, box(row, 1, 1));
			registry.setComponent(id, SpatialCategory, { mask });
			return id;
		});
		await world.tick();

		const planes = planesOf(box(0, 0, 0, 4));
		const out = new SpatialPageResultBuffer();
		for (const mask of [SpatialMask.All, highBit | 3]) {
			grid.queryFrustumPages(planes, mask, out);
			expect(out.count).toBe(1);
			expect(out.wholePages[0]).toBe(1);
			expect(out.rowCount).toBe(0);
			expect(out.rows.length).toBe(0);
			expect(ids(grid, grid.queryFrustum(planes, mask))).toEqual([...entities].sort());
		}

		grid.queryFrustumPages(planes, highBit, out);
		expect(out.wholePages[0]).toBe(0);
		expect(out.rowCount).toBe(1);
		expect(out.rows[0]).toBe(1);
		expect(ids(grid, grid.queryFrustum(planes, highBit))).toEqual([entities[1]]);
		expect(grid.queryFrustumPages(planes, SpatialMask.None).count).toBe(0);
		expect(grid.queryFrustum(planes, SpatialMask.None).count).toBe(0);

		registry.setComponent(entities[1], SpatialCategory, { mask: SpatialMask.None });
		await world.tick();
		grid.queryFrustumPages(planes, SpatialMask.All, out);
		expect(out.wholePages[0]).toBe(0);
		expect(out.rowCount).toBe(2);
		expect([...out.rows.subarray(0, out.rowCount)].sort()).toEqual([0, 2]);
		expect(ids(grid, grid.queryFrustum(planes))).toEqual([entities[0], entities[2]].sort());

		registry.setComponent(entities[1], SpatialCategory, { mask: 3 });
		await world.tick();
		const restored = grid.queryFrustumPages(planes, 3, new SpatialPageResultBuffer());
		expect(restored.wholePages[0]).toBe(1);
		expect(restored.rows.length).toBe(0);
	});

	it('compresses individual mask matches and preserves offsets across both layers', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(PackedGrid3, { cellSize: 2, bounds: box(0, 0, 0, 8) }))
			.build();
		const grid = world.resources.get(SpatialIndex3) as PackedGrid3;
		const { registry } = world;
		// The first two masks match different requested bits and both contain extra bits.
		const entities = [5, 10, 0, 2, 0].map((mask, row) => {
			const id = registry.createEntity(
				row < 2
					? [Aabb3, SpatialCategory]
					: [Aabb3, SpatialCategory, SpatialStatic]
			);
			registry.setComponent(id, Aabb3, box(row, 1, 1));
			registry.setComponent(id, SpatialCategory, { mask });
			return id;
		});
		await world.tick();

		const planes = planesOf(box(0, 0, 0, 6));
		const out = grid.queryFrustumPages(planes, 3);
		expect(out.count).toBe(2);
		expect(out.rowCount).toBe(1);
		expect([...out.wholePages.subarray(0, 2)].sort()).toEqual([0, 1]);
		expect(out.offsets[out.count]).toBe(1);
		expect(out.rows[0]).toBe(1);
		expect(ids(grid, grid.queryFrustum(planes, 3))).toEqual(
			[entities[0], entities[1], entities[3]].sort()
		);
	});

	it('keeps visibility bits separate across unaligned pages, layers and consecutive views', () => {
		const source = (tableId: number): SpatialBatches<Bounds3Columns> => {
			const pages = [31, 2, 1, 4097].map((count, pageId) => {
				const x = Float32Array.from({ length: count }, (_, i) =>
					(i + tableId) % 2 ? 6 : 1
				);
				// The first row of each page is outside the grid but inside the first view.
				x[0] = -1;
				const y = new Float32Array(count);
				return {
					tableId,
					pageId,
					count,
					entities: Array.from({ length: count }, (_, i) =>
						BigInt(tableId * 100_000 + pageId * 10_000 + i + 1)
					),
					bounds: { minX: x, minY: y, minZ: y, maxX: x, maxY: y, maxZ: y },
					category: { mask: Uint32Array.from(x, (value) => (value === 6 ? 2 : 1)) },
					membershipRevision: 1,
					boundsRevision: 1,
					categoryRevision: 1
				};
			});
			return {
				pages: {
					get: (_, pageId) => pages[pageId],
					[Symbol.iterator]: () => pages[Symbol.iterator]()
				},
				[Symbol.iterator]: () => [][Symbol.iterator]()
			};
		};
		const layers = [source(0), source(1)];
		const grid = new PackedGrid3(
			{ moving: layers[0], stationary: layers[1] },
			{ cellSize: 2, bounds: box(0, 0, 0, 8) }
		);
		grid.init();
		publishGrid(grid);
		for (const view of [box(-2, -2, -2, 4), box(4, -2, -2, 4)]) {
			const planes = planesOf(view);
			const result = grid.queryFrustumPages(planes);
			const actual: EntityId[] = [];
			for (let i = 0; i < result.count; i++) {
				const page = layers[result.tableIds[i]].pages!.get(
					result.tableIds[i],
					result.pageIds[i]
				)!;
				if (result.wholePages[i]) {
					actual.push(...Array.from(page.entities));
				} else {
					for (let j = result.offsets[i]; j < result.offsets[i + 1]; j++) {
						actual.push(page.entities[result.rows[j]]);
					}
				}
			}
			expect(actual.sort()).toEqual(ids(grid, grid.queryFrustum(planes)));
			const accepted = view.minX < 0 ? 1 : 2;
			expect(ids(grid, grid.queryFrustum(planes, accepted))).toEqual(actual);
			expect(grid.queryFrustumPages(planes, accepted === 1 ? 2 : 1).count).toBe(0);
		}
		grid.dispose();
	});

	it('keeps tangent and overflow hits when a tilted plane crosses a dense cell', () => {
		const count = 4096;
		const minX = new Float64Array(count).fill(0.25);
		const maxX = minX.slice();
		const axis = new Float64Array(count).fill(1);
		const mask = new Uint32Array(count).fill(1);
		// At y = z = 1 the tilted plane accepts x >= 3. Two boxes in the
		// same cell almost touch the plane, but only the first reaches it.
		maxX[0] = 3;
		maxX[1] = 3 - 1e-10;
		minX[2] = maxX[2] = 4;
		minX[3] = 2.75;
		maxX[3] = 9;
		const page = {
			tableId: 1,
			pageId: 0,
			count,
			entities: Array.from({ length: count }, (_, i) => BigInt(i + 1)),
			bounds: { minX, maxX, minY: axis, maxY: axis, minZ: axis, maxZ: axis },
			category: { mask },
			membershipRevision: 1,
			boundsRevision: 1,
			categoryRevision: 1
		};
		const source = (pages: SpatialPage<Bounds3Columns>[]): SpatialBatches<Bounds3Columns> => ({
			pages: {
				get: (_, pageId) => pages[pageId],
				[Symbol.iterator]: () => pages[Symbol.iterator]()
			},
			[Symbol.iterator]: () => [][Symbol.iterator]()
		});
		const grid = new PackedGrid3(
			{ moving: source([page]), stationary: source([]) },
			{ cellSize: 1, bounds: box(0, 0, 0, 7) }
		);
		const planes = planesOf(box(0, 0, 0, 7));
		planes.splice(20, 4, 1, -1, 0.5, -2.5);
		const check = (expected: number[]) => {
			const flat = grid.queryFrustum(planes);
			expect([...flat.handles.subarray(0, flat.count)].sort()).toEqual(expected);
			const grouped = grid.queryFrustumPages(planes);
			expect([...grouped.rows.subarray(0, grouped.rowCount)]).toEqual(expected);
		};
		try {
			grid.init();
			publishGrid(grid);
			check([0, 2, 3]);
			planes[7] = 3;
			check([0, 3]);
			mask[0] = 0;
			page.categoryRevision++;
			publishGrid(grid);
			check([3]);
			expect(grid.nearest(3, 1, 1, 0)).toBe(4n);
			expect(ids(grid, grid.queryRadius(3, 1, 1, 0))).toEqual([4n]);
		} finally {
			grid.dispose();
		}
	});

	it('includes boxes reaching past a cell group and filters the final partial group', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(PackedGrid3, { cellSize: 1, bounds: box(-16, -16, -16, 32) }))
			.build();
		const grid = world.resources.get(SpatialIndex3) as PackedGrid3;
		const { registry } = world;
		// Interleave 25 X cells on every page. The box at -9 reaches the
		// plane at -7 even though its owner belongs to the preceding group.
		const rows = Array.from({ length: 4500 }, (_, i) => {
			const entity = registry.createEntity([Aabb3, SpatialCategory]);
			const x = i % 25 - 16;
			const y = Math.floor(i / 25) % 4;
			const bounds = box(x, y, 0, x === -9 ? 2 : 0.25);
			const mask = i % 3 ? 1 : 2;
			registry.setComponent(entity, Aabb3, bounds);
			registry.setComponent(entity, SpatialCategory, { mask });
			return { entity, bounds, mask };
		});
		await world.tick();

		const planes = planesOf(box(-7, -1, -1, 16));
		const selected = aabbRows.resolve(world);
		// The right plane intersects the last group diagonally at x + y = 9.
		planes[5] = -1;
		for (const mask of [1, 2, SpatialMask.All]) {
			const expected = rows
				.filter((row) =>
					(row.mask & mask) &&
					row.bounds.maxX >= -7 &&
					row.bounds.minX + row.bounds.minY <= 9
				)
				.map((row) => row.entity);
			const visible = grid.queryFrustumPages(planes, mask);
			expect(pageIds(selected, visible)).toEqual(expected);
			expect(ids(grid, grid.queryFrustum(planes, mask))).toEqual(expected.sort());
		}
	});

	it('keeps dense-cell frustum grouping correct across changing and compacted source pages', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(PackedGrid3, { cellSize: 4, bounds: box(-32, -32, -32, 96) }))
			.build();
		const grid = world.resources.get(SpatialIndex3) as PackedGrid3;
		const { registry } = world;
		const idsByRow = Array.from({ length: 5000 }, (_, i) => {
			const entity = registry.createEntity([Aabb3]);
			registry.setComponent(
				entity,
				Aabb3,
				box((i * 37) % 32, (i * 17) % 24, (i * 7) % 16, 1)
			);
			return entity;
		});
		await world.tick();
		const selected = aabbRows.resolve(world);
		const bounds = box(4, 4, 4, 8);
		for (let step = 0; step < 6; step++) {
			const expected: EntityId[] = [];
			for (const [count, entities, column] of selected) {
				for (let row = 0; row < count; row++) {
					if (
						column.minX[row] <= bounds.maxX &&
						column.maxX[row] >= bounds.minX &&
						column.minY[row] <= bounds.maxY &&
						column.maxY[row] >= bounds.minY &&
						column.minZ[row] <= bounds.maxZ &&
						column.maxZ[row] >= bounds.minZ
					) {
						expected.push(entities[row]);
					}
				}
			}
			const result = grid.queryFrustumPages(planesOf(bounds));
			expect(pageIds(selected, result).sort()).toEqual(expected.sort());
			expect(ids(grid, grid.queryFrustum(planesOf(bounds)))).toEqual(expected);
			for (let i = step; i < idsByRow.length; i += 7) {
				registry.setComponent(
					idsByRow[i],
					Aabb3,
					box((i * 37 + step * 4) % 32, 10, 10, step % 2 ? 1 : 20)
				);
			}
			await world.tick();
		}
	});
	it('preserves queries as entries move across the configured region boundary', async () => {
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(PackedGrid3, { cellSize: 2, bounds: box(0, 0, 0, 8) }))
			.build();
		const grid = world.resources.get(SpatialIndex3) as PackedGrid3;
		const { registry } = world;
		const entries = Array.from({ length: 40 }, () => registry.createEntity([Aabb3]));
		for (const id of entries) {
			registry.setComponent(id, Aabb3, box(1, 1, 1, 0.5));
		}
		const target = entries[0];
		const ray = {
			originX: -20,
			originY: 1,
			originZ: 1,
			directionX: 1,
			directionY: 0,
			directionZ: 0,
			maxDistance: 100
		};
		for (const x of [1, 9.5, 20, -8, 1]) {
			const bounds = box(x, 1, 1, 1);
			registry.setComponent(target, Aabb3, bounds);
			await world.tick();
			const expected = x === 1 ? [...entries].sort() : [target];
			expect(ids(grid, grid.queryAabb(bounds))).toEqual(expected);
			expect(ids(grid, grid.queryRadius(x, 1, 1, 0))).toEqual(expected);
			expect(ids(grid, grid.queryFrustum(planesOf(bounds)))).toEqual(expected);
			expect(ids(grid, grid.raycastAll(ray))).toEqual([...entries].sort());
		}

		for (const id of entries) {
			registry.setComponent(id, Aabb3, box(20, 1, 1, 0.5));
		}
		await world.tick();
		expect(ids(grid, grid.queryAabb(box(20, 1, 1, 1)))).toEqual([...entries].sort());
		expect(ids(grid, grid.raycastAll(ray))).toEqual([...entries].sort());
		expect(grid.queryAabb(box(0, 0, 0, 8)).count).toBe(0);
		for (const id of entries) {
			registry.destroyEntity(id);
		}
		await world.tick();
		expect(grid.raycastAll(ray).count).toBe(0);
		const replacement = registry.createEntity([Aabb3]);
		registry.setComponent(replacement, Aabb3, box(1, 1, 1, 0.5));
		await world.tick();
		expect(ids(grid, grid.queryAabb(box(1, 1, 1, 1)))).toEqual([replacement]);
	});

	it('rejects invalid grid configurations before allocating cell storage', () => {
		const rows = { moving: [], stationary: [] };
		expect(() => new PackedGrid3(rows, { cellSize: 0, bounds: box(0, 0, 0, 8) })).toThrow(
			'cell size'
		);
		expect(() => new PackedGrid3(rows, { cellSize: 1, bounds: box(0, 0, 0, -1) })).toThrow(
			'grid bounds'
		);
		expect(
			() => new PackedGrid3(rows, { cellSize: 1, bounds: box(0, 0, 0, Infinity) })
		).toThrow('grid bounds');
		expect(() => new PackedGrid3(rows, { cellSize: 1, bounds: box(-1e10, 0, 0, 1) })).toThrow(
			'coordinate range'
		);
		expect(() => new PackedGrid3(rows, { cellSize: 1, bounds: box(0, 0, 0, 100000) })).toThrow(
			'cell capacity'
		);
	});
	it('preserves exact containment and ordered ties in both nearest loops', () => {
		const x = new Float64Array(64).fill(7);
		x.set([1e-201, 5, 3]);
		const y = new Float64Array(x.length);
		const mask = new Uint32Array(x.length).fill(1);
		mask[3] = 2;
		const bounds = { minX: x, minY: y, minZ: y, maxX: x, maxY: y, maxZ: y };
		const entities = Array.from(x, (_, row) => BigInt(row + 1));
		const grid = new PackedGrid3(
			{ moving: [[x.length, entities, bounds, { mask }]], stationary: [] },
			{ cellSize: 1, bounds: { ...box(0, 0, 0), maxX: 7 } }
		);
		try {
			grid.init();
			publishGrid(grid);
			for (const filter of [1, SpatialMask.All]) {
				// Squaring the first point's distance underflows to zero.
				expect(grid.nearest(0, 0, 0, 0, filter)).toBe(NIL_ID);
				// The lower handle is in the positive cell, which is visited second.
				expect(grid.nearest(4, 0, 0, 1, filter)).toBe(2n);
			}
		} finally {
			grid.dispose();
		}
	});

	it('prunes nearest searches without losing multi-cell bounds, overflow entries or ordered ties', () => {
		type Entry = { id: EntityId; bounds: Bounds3; mask: number };
		const moving: Entry[] = [
			{ id: 1n, bounds: { minX: -8, minY: 0, minZ: 0, maxX: 8, maxY: 0, maxZ: 0 }, mask: 1 },
			{ id: 2n, bounds: box(7.5, 0, 0), mask: 1 },
			{ id: 3n, bounds: box(-1.5, 0, 0), mask: 2 },
			{ id: 4n, bounds: box(1.5, 0, 0), mask: 2 },
			{ id: 5n, bounds: box(30, 0, 0), mask: 4 },
			{ id: 6n, bounds: box(1e-201, 0, 0), mask: 16 }
		];
		const stationary: Entry[] = [
			{ id: 101n, bounds: box(0, 1.5, 0), mask: 2 },
			{ id: 102n, bounds: box(-12, -12, -12, 24), mask: 8 },
			{ id: 103n, bounds: box(2e-201, 0, 0), mask: 16 }
		];
		let seed = 62031;
		const random = () => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return seed / 2 ** 32;
		};
		for (let i = 0; i < 80; i++) {
			const entry = {
				id: BigInt(1000 + i),
				bounds: box(random() * 40 - 20, random() * 40 - 20, random() * 40 - 20, i % 5),
				mask: 32
			};
			(i % 2 === 0 ? moving : stationary).push(entry);
		}
		const source = (entries: Entry[]): SpatialBatches<Bounds3Columns> => [
			[
				entries.length,
				entries.map((entry) => entry.id),
				{
					minX: entries.map((entry) => entry.bounds.minX),
					minY: entries.map((entry) => entry.bounds.minY),
					minZ: entries.map((entry) => entry.bounds.minZ),
					maxX: entries.map((entry) => entry.bounds.maxX),
					maxY: entries.map((entry) => entry.bounds.maxY),
					maxZ: entries.map((entry) => entry.bounds.maxZ)
				},
				{ mask: entries.map((entry) => entry.mask) }
			]
		];
		const grid = new PackedGrid3(
			{ moving: source(moving), stationary: source(stationary) },
			{
				cellSize: 2,
				bounds: box(-16, -16, -16, 32)
			}
		);
		try {
			grid.init();
			publishGrid(grid);

			expect(grid.nearest(7, 0, 0, 0, 1)).toBe(1n);
			expect(grid.nearest(0, 0, 0, 1.5, 2)).toBe(3n);
			expect(grid.nearest(30, 0, 0, 0, 4)).toBe(5n);
			expect(grid.nearest(0, 0, 0, 0, 8)).toBe(102n);
			expect(grid.nearest(0, 0, 0, 1e-200, 16)).toBe(6n);
			expect(grid.nearest(0, 0, 0, 0, 16)).toBe(NIL_ID);
			expect(grid.nearest(0, 0, 0, Infinity, 0)).toBe(NIL_ID);

			for (let i = 0; i < 360; i++) {
				const x = random() * 80 - 40;
				const y = random() * 80 - 40;
				const z = random() * 80 - 40;
				const radius = [0, 3, 10, 30, Infinity][i % 5];
				const mask = [1, 2, 4, 8, 32, 63][i % 6];
				let best: EntityId = NIL_ID;
				let limit = radius;
				for (const entry of [...moving, ...stationary]) {
					if (!(entry.mask & mask)) {
						continue;
					}
					const candidate = distance(entry.bounds, x, y, z);
					if (candidate < limit || (candidate === limit && best === NIL_ID)) {
						limit = candidate;
						best = entry.id;
					}
				}
				expect(grid.nearest(x, y, z, radius, mask)).toBe(best);
			}
		} finally {
			grid.dispose();
		}
	});
});
