import { describe, expect, it, vi } from 'vitest';

import { INSTANCE_POSITION_FLOATS, markInstanceRange } from '../src/graphics/frame';
import { InstanceArena } from '../src/graphics/instance-arena';
import { fullLayout, InstanceField, instanceLayouts } from '../src/graphics/instance-layout';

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
	layout: fullLayout,
	count,
	positions: {
		data: new Float32Array(INSTANCE_POSITION_FLOATS * count).fill(value),
		start: Infinity,
		end: 0
	},
	attributes: {
		data: new Float32Array(fullLayout.stride * count).fill(value + 10),
		start: Infinity,
		end: 0
	}
});

describe('shared instance buffers', () => {
	it('uploads both streams when the browser has no shared memory', () => {
		vi.stubGlobal('SharedArrayBuffer', undefined);
		try {
			const writes: number[] = [];
			using arena = new InstanceArena({
				maxBufferSize: 1 << 20,
				create: (size) => size,
				write: (_, __, data) => {
					expect(data.buffer).toBeInstanceOf(ArrayBuffer);
					writes.push(data[0]);
				},
				destroy: () => {}
			});
			arena.stage(batch(7));
			arena.flush();
			expect(writes).toEqual([7, 17]);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('keeps new streams attached when a batch outgrows its old allocation', () => {
		using arena = new InstanceArena({
			maxBufferSize: 1 << 20,
			create: (size) => size,
			write: () => {},
			destroy: () => {}
		});
		const growing = batch(1);
		const first = arena.stage(growing);
		arena.flush();

		const larger = batch(9, 8);
		growing.count = larger.count;
		growing.positions.data = larger.positions.data;
		growing.attributes.data = larger.attributes.data;
		const next = arena.stage(growing, first);
		expect(next.start).toBe(4);
		expect(next.slab.positions.owns(next.start, growing.positions)).toBe(true);
		expect(next.slab.attributes!.owns(next.start, growing.attributes)).toBe(true);
		const reused = arena.stage(batch(7));
		expect(reused.start).toBe(first.start);
		expect(growing.positions.data[0]).toBe(9);
		expect(growing.attributes.data[0]).toBe(19);
	});

	it('rebinds the vertex format when two layouts have the same stride', () => {
		using arena = new InstanceArena({
			maxBufferSize: 1 << 20,
			create: (size) => new TestBuffer(size),
			write: () => {},
			destroy: (buffer) => buffer.destroy()
		});
		const source = batch(2);
		source.layout = instanceLayouts[InstanceField.Scale];
		source.attributes.data = new Float32Array(source.count * 3).fill(1);
		const first = arena.stage(source);
		arena.flush();

		source.layout = instanceLayouts[InstanceField.Tint];
		source.attributes.data.fill(0.5);
		const next = arena.stage(source, first);
		expect(next.slab).not.toBe(first.slab);
		expect(first.slab.positions.buffer.destroyed).toBe(true);
		expect(next.slab.attributes!.stride).toBe(3);
		expect(source.attributes.data[0]).toBe(0.5);
		expect(source.positions.data[0]).toBe(2);
	});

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
		expect(first.attributes.data.buffer).toBe(second.attributes.data.buffer);
		expect(first.attributes.data.buffer).toBeInstanceOf(SharedArrayBuffer);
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

		writes.length = 0;
		second.attributes.data[1] = 27;
		markInstanceRange(second.attributes, 1, 2);
		arena.stage(second, b);
		arena.flush();
		expect(writes).toEqual([{ buffer: b.slab.attributes!.buffer, offset: 180, count: 1 }]);
		expect(b.slab.attributes!.buffer.values[45]).toBe(27);

		arena.release(a);
		expect(first.attributes.data.buffer).not.toBe(second.attributes.data.buffer);
		expect(first.positions.data.buffer).not.toBe(second.positions.data.buffer);
		const reused = arena.stage(batch(7));
		expect(reused.start).toBe(a.start);
		expect(reused.slab).toBe(b.slab);
		arena.flush();
		expect(first.attributes.data[0]).toBe(11);
		expect(reused.slab.attributes!.buffer.values[0]).toBe(17);
		expect(reused.slab.positions.buffer.values[0]).toBe(7);
		expect(reused.slab.positions.buffer.values[15]).toBe(9);

		// A later batch can use the space reserved while its model was still loading.
		const streamed = arena.stage(batch(3, 4096));
		expect(streamed.slab).toBe(b.slab);
	});
});
