import { describe, expect, it } from 'vitest';

import {
	INSTANCE_ATTRIBUTE_FLOATS,
	INSTANCE_POSITION_FLOATS,
	markInstanceRange
} from '../src/graphics/frame';
import { InstanceArena } from '../src/graphics/instance-arena';

class TestBuffer implements Disposable {
	public readonly values: Float32Array;
	public destroyed = false;

	public constructor(size: number) {
		this.values = new Float32Array(size / Float32Array.BYTES_PER_ELEMENT);
	}
	public destroy(): void {
		this.destroyed = true;
	}
	public [Symbol.dispose](): void {
		this.destroy();
	}
}

const batch = (value: number, count = 4) => ({
	count,
	positions: {
		data: new Float32Array(INSTANCE_POSITION_FLOATS * count).fill(value),
		start: Infinity,
		end: 0
	},
	attributes: {
		data: new Float32Array(INSTANCE_ATTRIBUTE_FLOATS * count).fill(value + 10),
		start: Infinity,
		end: 0
	}
});

describe('shared instance buffers', () => {
	it('coalesces uploads across batches and keeps stable offsets for changed positions', () => {
		const writes: { buffer: TestBuffer; offset: number; count: number }[] = [];
		using arena = new InstanceArena<TestBuffer>({
			maxBufferSize: 1 << 20,
			create: (size) => new TestBuffer(size),
			write(buffer, offset, data, start = 0, count = data.length - start) {
				writes.push({ buffer, offset, count });
				buffer.values.set(
					data.subarray(start, start + count),
					offset / Float32Array.BYTES_PER_ELEMENT
				);
			},
			destroy: (buffer) => buffer.destroy()
		});
		const first = batch(1);
		const second = batch(2);
		arena.reserve([first, second], 4096);
		const a = arena.stage(first);
		const b = arena.stage(second);
		expect(first.positions.data.buffer).toBe(second.positions.data.buffer);
		arena.flush();
		expect(a.slab).toBe(b.slab);
		expect(writes.map(({ count }) => count)).toEqual([24, 88]);
		expect(a.slab.positions.buffer.values[0]).toBe(1);
		expect(a.slab.positions.buffer.values[12]).toBe(2);

		writes.length = 0;
		second.positions.data[3] = 9;
		markInstanceRange(second.positions, 3, 6);
		expect(arena.stage(first, a)).toBe(a);
		expect(arena.stage(second, b)).toBe(b);
		arena.flush();
		expect(writes).toEqual([{ buffer: a.slab.positions.buffer, offset: 60, count: 3 }]);
		expect(a.slab.positions.buffer.values[15]).toBe(9);

		arena.release(a);
		expect(first.positions.data.buffer).not.toBe(second.positions.data.buffer);
		const reused = arena.stage(batch(7));
		expect(reused.start).toBe(a.start);
		expect(reused.slab).toBe(b.slab);
		arena.flush();
		expect(reused.slab.positions.buffer.values[0]).toBe(7);
		expect(reused.slab.positions.buffer.values[15]).toBe(9);

		// A later batch can use the space reserved while its model was still loading.
		const streamed = arena.stage(batch(3, 4096));
		expect(streamed.slab).toBe(b.slab);
	});
});
