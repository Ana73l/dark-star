import { describe, expect, it } from 'vitest';

import { ShardBuffer, buildShardBatches } from '../../src/system/executors/parallel/shard-buffer';

describe('ShardBuffer', () => {
	it('resizes and preserves shard data', () => {
		const buffer = new ShardBuffer(1, false);
		buffer.push(1, 2, 0, 4);
		buffer.push(3, 4, 0, 8);

		expect(buffer.length).toBe(2);
		expect(buffer.tableIds[0]).toBe(1);
		expect(buffer.pageIds[0]).toBe(2);
		expect(buffer.rowEnds[0]).toBe(4);
		expect(buffer.tableIds[1]).toBe(3);
		expect(buffer.pageIds[1]).toBe(4);
		expect(buffer.rowEnds[1]).toBe(8);

		buffer.clear();
		expect(buffer.length).toBe(0);
	});

	it('builds batches by target rows and caps batch count', () => {
		const buffer = new ShardBuffer(4, false);
		buffer.push(1, 0, 0, 5);
		buffer.push(1, 1, 0, 5);
		buffer.push(2, 0, 0, 5);
		buffer.push(2, 1, 0, 5);

		const batches = [];
		const count = buildShardBatches(buffer, 10, batches, 10);
		expect(count).toBe(2);
		expect(batches[0].start).toBe(0);
		expect(batches[0].count).toBe(2);
		expect(batches[1].start).toBe(2);
		expect(batches[1].count).toBe(2);

		const capped = buildShardBatches(buffer, 3, batches, 1);
		expect(capped).toBe(1);
		expect(batches[0].count).toBe(4);
	});
});
