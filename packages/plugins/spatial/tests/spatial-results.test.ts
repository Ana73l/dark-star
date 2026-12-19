import { describe, expect, it } from 'vitest';

import { RayResults, SpatialBatchResults, SpatialPairResults, SpatialResults } from '../src';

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

	it('reuses compressed batch storage, including zero-match queries', () => {
		const results = new SpatialBatchResults(3, 2);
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
		const results = new SpatialPairResults(1);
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
});
