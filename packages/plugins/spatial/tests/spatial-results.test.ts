import { describe, expect, it } from 'vitest';

import { createWorld, component, f32, NIL_ID, query, read, resource, system, tag, u64, write } from '@dark-star/ecs';
import { Aabb3, Geometry3 } from '@dark-star/geometry3';

import {
	RayResultBuffer, Spatial3, SpatialBatchResultBuffer, SpatialCategory, SpatialIndex3, SpatialPageResultBuffer,
	SpatialPairResultBuffer, SpatialQueryBuffers, SpatialResultBuffer
} from '../src';
import type { Bounds3 } from '../src';
import { RecordingStructure3 } from './fixtures/recording-structure';

describe('Spatial result buffers', () => {
	it('grows reusable handles and preserves only active entries', () => {
		const results = new SpatialResultBuffer(2);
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
		const results = new RayResultBuffer(1);
		results.reset(3);
		results.count = 1;
		results.handles[0] = 15;
		results.distances[0] = 2.5;
		results.reserve(3);
		expect(results.handles.length).toBe(results.distances.length);
		expect(results.handles[0]).toBe(15);
		expect(results.distances[0]).toBe(2.5);
	});

	it('reuses compressed batch storage, including zero-match queries', () => {
		const results = new SpatialBatchResultBuffer(3, 2);
		results.reset(11, 3);
		results.count = 2;
		results.offsets.set([0, 1, 1, 2]);
		results.handles.set([2, 5]);
		const original = results.offsets;
		results.reserveQueries(3);
		expect(results.offsets).toBe(original);
		results.reserveQueries(7);
		results.reserve(4);
		expect([...results.offsets.subarray(0, 4)]).toEqual([0, 1, 1, 2]);
		expect([...results.handles.subarray(0, 2)]).toEqual([2, 5]);
		results.reset(12, 0);
		expect(results.count).toBe(0);
		expect(results.queryCount).toBe(0);
		expect(results.offsets[0]).toBe(0);
		expect(results.revision).toBe(12);
	});

	it('grows pair columns together while preserving pairs and revisions', () => {
		const results = new SpatialPairResultBuffer(1);
		results.reset(3);
		results.count = 1;
		results.first[0] = 4;
		results.second[0] = 9;
		const original = results.first;
		results.reserve(1);
		expect(results.first).toBe(original);
		results.reserve(3);
		expect(results.first.length).toBe(results.second.length);
		expect(results.first[0]).toBe(4);
		expect(results.second[0]).toBe(9);
		results.reset(4);
		expect(results.count).toBe(0);
		expect(results.revision).toBe(4);
	});

	it('retains whole-page and partial-row entries when page result storage grows', () => {
		const results = new SpatialPageResultBuffer(2, 3);
		results.reset(12);
		results.count = 2;
		results.rowCount = 3;
		results.tableIds.set([7, 7]);
		results.pageIds.set([0, 3]);
		results.membershipRevisions.set([9, 10]);
		results.wholePages.set([1, 0]);
		results.offsets.set([0, 0, 3]);
		results.rows.set([2, 18, 42]);
		const pages = results.pageIds;
		const rows = results.rows;
		results.reservePages(2);
		results.reserveRows(3);
		expect(results.pageIds).toBe(pages);
		expect(results.rows).toBe(rows);
		results.reservePages(4);
		results.reserveRows(6);
		expect([...results.tableIds.subarray(0, 2)]).toEqual([7, 7]);
		expect([...results.pageIds.subarray(0, 2)]).toEqual([0, 3]);
		expect([...results.membershipRevisions.subarray(0, 2)]).toEqual([9, 10]);
		expect([...results.wholePages.subarray(0, 2)]).toEqual([1, 0]);
		expect([...results.offsets.subarray(0, 3)]).toEqual([0, 0, 3]);
		expect([...results.rows.subarray(0, 3)]).toEqual([2, 18, 42]);
		expect(results.count).toBe(2);
		expect(results.rowCount).toBe(3);
		expect(results.revision).toBe(12);

		results.reset(13);
		expect(results.count).toBe(0);
		expect(results.rowCount).toBe(0);
		expect(results.offsets[0]).toBe(0);
		expect(results.revision).toBe(13);
		expect(results.rows.length).toBeGreaterThanOrEqual(6);
		results[Symbol.dispose]();
		expect(results.tableIds.length).toBe(0);
		expect(results.pageIds.length).toBe(0);
		expect(results.membershipRevisions.length).toBe(0);
		expect(results.wholePages.length).toBe(0);
		expect([...results.offsets]).toEqual([0]);
		expect(results.rows.length).toBe(0);
		expect(results.revision).toBe(0);
		results.reservePages(1);
		results.reserveRows(1);
		expect(results.offsets.length).toBe(2);
		expect(results.rows.length).toBe(1);
	});

	it('allocates nearest-entity storage on demand and retains its capacity', () => {
		const buffers = new SpatialQueryBuffers();
		const initial = buffers.nearest(3);
		expect(initial).toBeInstanceOf(BigUint64Array);
		expect(initial.length).toBeGreaterThanOrEqual(3);
		expect(buffers.nearest(2)).toBe(initial);
		const grown = buffers.nearest(8);
		expect(grown.length).toBeGreaterThanOrEqual(8);
		expect(buffers.nearest(4)).toBe(grown);
	});

	it('releases result capacity through dispose and the disposable protocol', () => {
		const matches = new SpatialResultBuffer(8);
		matches.reset(5);
		matches.count = 2;
		matches.dispose();
		expect(matches.handles.length).toBe(0);
		expect(matches.count).toBe(0);
		expect(matches.revision).toBe(0);

		const batch = new SpatialBatchResultBuffer(4, 8);
		batch.reset(5, 3);
		batch.count = 2;
		batch[Symbol.dispose]();
		expect(batch.handles.length).toBe(0);
		expect([...batch.offsets]).toEqual([0]);
		expect(batch.queryCount).toBe(0);
		expect(batch.count).toBe(0);
		expect(batch.revision).toBe(0);

		const rays = new RayResultBuffer(8);
		rays.reset(5);
		rays.count = 2;
		rays[Symbol.dispose]();
		expect(rays.handles.length).toBe(0);
		expect(rays.distances.length).toBe(0);
		expect(rays.count).toBe(0);
		expect(rays.revision).toBe(0);

		const pairs = new SpatialPairResultBuffer(8);
		pairs.reset(5);
		pairs.count = 2;
		pairs[Symbol.dispose]();
		expect(pairs.first.length).toBe(0);
		expect(pairs.second.length).toBe(0);
		expect(pairs.count).toBe(0);
		expect(pairs.revision).toBe(0);

		batch.dispose();
		batch.reset(6, 2);
		batch.reserve(4);
		expect(batch.queryCount).toBe(2);
		expect(batch.offsets.length).toBeGreaterThanOrEqual(3);
		expect(batch.handles.length).toBeGreaterThanOrEqual(4);
	});

	it('releases all default query destinations together', () => {
		const buffers = new SpatialQueryBuffers();
		buffers.matches.reserve(32);
		buffers.batch.reset(5, 32);
		buffers.batch.reserve(64);
		buffers.pages.reservePages(16);
		buffers.pages.reserveRows(64);
		buffers.pairs.reserve(32);
		buffers.rays.reserve(32);
		buffers.nearest(32);
		buffers.hit.handle = 5;
		buffers.hit.distance = 10;

		buffers[Symbol.dispose]();

		expect(buffers.matches.handles.length).toBe(0);
		expect(buffers.batch.handles.length).toBe(0);
		expect([...buffers.batch.offsets]).toEqual([0]);
		expect(buffers.pages.tableIds.length).toBe(0);
		expect(buffers.pages.rows.length).toBe(0);
		expect([...buffers.pages.offsets]).toEqual([0]);
		expect(buffers.pairs.first.length).toBe(0);
		expect(buffers.pairs.second.length).toBe(0);
		expect(buffers.rays.handles.length).toBe(0);
		expect(buffers.rays.distances.length).toBe(0);
		expect(buffers.nearest(0).length).toBe(0);
		expect(buffers.hit).toEqual({ handle: 0, distance: 0 });

		buffers.dispose();
		expect(buffers.nearest(0).length).toBe(0);
	});

	it('releases explicit and structure-owned buffers during world disposal', async () => {
		const ExplicitBatch = resource(() => new SpatialBatchResultBuffer(16, 64), { mainThreadOnly: false });
		const world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(RecordingStructure3))
			.registerResource(ExplicitBatch)
			.build();
		try {
			const index = world.resources.get(SpatialIndex3);
			const explicit = world.resources.get(ExplicitBatch);
			const bounds = {
				minX: [0], minY: [0], minZ: [0],
				maxX: [1], maxY: [1], maxZ: [1]
			};
			const internal = index.queryAabbs(1, bounds);
			internal.reserve(64);

			await world.dispose();

			expect(explicit.handles.length).toBe(0);
			expect(explicit.offsets.length).toBe(1);
			expect(internal.handles.length).toBe(0);
			expect(internal.offsets.length).toBe(1);
			expect(internal.queryCount).toBe(0);
		} finally {
			await world.dispose();
		}
	});

	it('returns internally managed result buffers and accepts independent destinations', async () => {
		await using world = await createWorld().addPlugin(Geometry3).addPlugin(Spatial3(RecordingStructure3)).build();
		await using otherWorld = await createWorld().addPlugin(Geometry3).addPlugin(Spatial3(RecordingStructure3)).build();
		const index = world.resources.get(SpatialIndex3);
		const other = otherWorld.resources.get(SpatialIndex3);
		const bounds = {
			minX: [0, 1, 2], minY: [0, 1, 2], minZ: [0, 1, 2],
			maxX: [1, 2, 3], maxY: [1, 2, 3], maxZ: [1, 2, 3]
		};
		const searches = { x: [0, 1], y: [0, 1], z: [0, 1], radius: [1, 1] };

		await world.tick();
		const matches = index.queryAabbs(3, bounds);
		expect(matches).toBeInstanceOf(SpatialBatchResultBuffer);
		expect(matches.queryCount).toBe(3);
		expect(matches.revision).toBe(index.revision);
		expect(other.queryAabbs(3, bounds)).not.toBe(matches);

		const independent = new SpatialBatchResultBuffer();
		expect(index.queryAabbs(1, bounds, undefined, independent)).toBe(independent);
		expect(matches.queryCount).toBe(3);
		expect(independent.queryCount).toBe(1);

		expect(index.queryRadii(2, searches)).toBe(matches);
		expect(matches.queryCount).toBe(2);
		expect(independent.queryCount).toBe(1);

		const pairs = index.queryOverlaps();
		expect(pairs).toBeInstanceOf(SpatialPairResultBuffer);
		expect(index.queryOverlaps({ includeStaticPairs: true })).toBe(pairs);
		const independentPairs = new SpatialPairResultBuffer();
		expect(index.queryOverlaps(undefined, independentPairs)).toBe(independentPairs);
		expect(other.queryOverlaps()).not.toBe(pairs);

		const box = { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 };
		const single = index.queryAabb(box);
		expect(single).toBeInstanceOf(SpatialResultBuffer);
		expect(index.queryFrustum(new Float32Array(24))).toBe(single);
		const pages = index.queryAabbPages(box);
		expect(pages).toBeInstanceOf(SpatialPageResultBuffer);
		expect(pages.revision).toBe(index.revision);
		expect(index.queryRadiusPages(0, 0, 0, 10)).toBe(pages);
		expect(index.queryFrustumPages(new Float32Array(24))).toBe(pages);
		expect(other.queryAabbPages(box)).not.toBe(pages);
		const independentPages = new SpatialPageResultBuffer();
		expect(index.queryAabbPages(box, undefined, independentPages)).toBe(independentPages);
		const ray = { originX: 0, originY: 0, originZ: 0, directionX: 1, directionY: 0, directionZ: 0, maxDistance: 1 };
		expect(index.raycast(ray)).toBeUndefined();
		expect(index.raycastAll(ray)).toBeInstanceOf(RayResultBuffer);

		const nearest = index.nearestBatch(2, searches);
		expect(nearest).toBeInstanceOf(BigUint64Array);
		expect(index.nearestBatch(1, searches)).toBe(nearest);
		const output = new BigUint64Array([1n, 2n, 3n]);
		expect(index.nearestBatch(2, searches, undefined, output)).toBe(output);
		expect([...output]).toEqual([NIL_ID, NIL_ID, 3n]);
	});

	it('writes nearest IDs directly into ECS component columns using per-row masks', async () => {
		const Search = component({ x: f32, y: f32, z: f32, radius: f32 });
		const Target = component({ entity: u64 });
		const findTargets = query()
			.with(Search, Target, SpatialCategory)
			.select(read(Search), write(Target), read(SpatialCategory))
			.system([read(SpatialIndex3)], (rows, index) => {
				for (const [count, searches, targets, categories] of rows) {
					index.nearestBatch(count, searches, categories.mask, targets.entity);
				}
			})
			.after(SpatialIndex3.rebuild);
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(RecordingStructure3))
			.registerComponent(Search)
			.registerComponent(Target)
			.registerSystem(findTargets)
			.build();
		const entity = world.registry.createEntity([Search, Target, SpatialCategory]);
		world.registry.setComponent(entity, Target, { entity: 42n });
		await world.tick();
		expect(world.registry.getComponent(entity, Target)?.entity).toBe(NIL_ID);
	});

	it('processes entire matching pages and partial rows through the declared ECS query', async () => {
		class PageStructure extends RecordingStructure3 {
			public override prepare(): void {
				// Activate membership revisions before the source is collected.
				void this.rows.moving.pages;
				super.prepare();
			}

			// A linear page scan is sufficient for exercising the result contract.
			public override queryAabbPages(bounds: Bounds3, _mask?: number, out = this.resetPageResults()): SpatialPageResultBuffer {
				out.reset(this.revision);
				for (const page of this.rows.moving.pages!) {
					const start = out.rowCount;
					for (let row = 0; row < page.count; row++) {
						const source = page.bounds;
						if (source.minX[row] <= bounds.maxX && source.maxX[row] >= bounds.minX &&
							source.minY[row] <= bounds.maxY && source.maxY[row] >= bounds.minY &&
							source.minZ[row] <= bounds.maxZ && source.maxZ[row] >= bounds.minZ) {
							out.reserveRows(out.rowCount + 1);
							out.rows[out.rowCount++] = row;
						}
					}
					const count = out.rowCount - start;
					if (count === 0) {
						continue;
					}

					out.reservePages(out.count + 1);
					const entry = out.count++;
					out.tableIds[entry] = page.tableId;
					out.pageIds[entry] = page.pageId;
					out.membershipRevisions[entry] = page.membershipRevision;
					out.wholePages[entry] = Number(count === page.count);
					if (count === page.count) {
						out.rowCount = start;
					}
					out.offsets[entry + 1] = out.rowCount;
				}
				return out;
			}
		}

		const Velocity = component({ x: f32 });
		const WholeGroup = tag();
		const bodies = query().with(Velocity).select(write(Velocity));
		const apply = system([read(SpatialIndex3), bodies], (spatial, bodies) => {
			const matches = spatial.queryAabbPages({ minX: 0, minY: 0, minZ: 0, maxX: 10, maxY: 10, maxZ: 10 });
			for (let i = 0; i < matches.count; i++) {
				const batch = bodies.getPage(matches.tableIds[i], matches.pageIds[i], matches.membershipRevisions[i]);
				if (!batch) {
					continue;
				}
				const [count, velocity] = batch;
				const x = velocity.x;
				if (matches.wholePages[i]) {
					for (let row = 0; row < count; row++) {
						x[row] += 5;
					}
				} else {
					for (let j = matches.offsets[i]; j < matches.offsets[i + 1]; j++) {
						x[matches.rows[j]] += 5;
					}
				}
			}
		}).after(SpatialIndex3.rebuild);
		await using world = await createWorld()
			.addPlugin(Geometry3)
			.addPlugin(Spatial3(PageStructure))
			.registerComponent(Velocity)
			.registerComponent(WholeGroup)
			.registerSystem(apply)
			.build();
		const partial = world.registry.createEntity([Aabb3, Velocity]);
		const excluded = world.registry.createEntity([Aabb3, Velocity]);
		const whole = world.registry.createEntity([Aabb3, Velocity, WholeGroup]);
		world.registry.createEntity([Aabb3]);
		world.registry.setComponent(excluded, Aabb3, { minX: 20, maxX: 21 });
		await world.tick();

		expect(world.registry.getComponent(partial, Velocity)?.x).toBe(5);
		expect(world.registry.getComponent(excluded, Velocity)?.x).toBe(0);
		expect(world.registry.getComponent(whole, Velocity)?.x).toBe(5);
	});
});
