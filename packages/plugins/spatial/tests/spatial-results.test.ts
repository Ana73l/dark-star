import { describe, expect, it } from 'vitest';

import { createWorld, component, f32, NIL_ID, query, read, resource, u64, write } from '@dark-star/ecs';

import {
	RayResultBuffer, Spatial3, SpatialBatchResultBuffer, SpatialCategory, SpatialIndex3,
	SpatialPairResultBuffer, SpatialQueryBuffers, SpatialResultBuffer
} from '../src';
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
		buffers.pairs.reserve(32);
		buffers.rays.reserve(32);
		buffers.nearest(32);
		buffers.hit.handle = 5;
		buffers.hit.distance = 10;

		buffers[Symbol.dispose]();

		expect(buffers.matches.handles.length).toBe(0);
		expect(buffers.batch.handles.length).toBe(0);
		expect([...buffers.batch.offsets]).toEqual([0]);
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
		await using world = await createWorld().addPlugin(Spatial3(RecordingStructure3)).build();
		await using otherWorld = await createWorld().addPlugin(Spatial3(RecordingStructure3)).build();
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

		const pairs = index.queryPairs();
		expect(pairs).toBeInstanceOf(SpatialPairResultBuffer);
		expect(index.queryPairs({ includeStaticPairs: true })).toBe(pairs);
		const independentPairs = new SpatialPairResultBuffer();
		expect(index.queryPairs(undefined, independentPairs)).toBe(independentPairs);
		expect(other.queryPairs()).not.toBe(pairs);

		const box = { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 };
		const single = index.queryAabb(box);
		expect(single).toBeInstanceOf(SpatialResultBuffer);
		expect(index.queryFrustum(new Float32Array(24))).toBe(single);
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
});
