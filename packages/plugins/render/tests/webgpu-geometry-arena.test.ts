import { describe, expect, it, vi } from 'vitest';

import { GeometryArena } from '../src/graphics/webgpu-geometry-arena';

describe('shared WebGPU mesh buffers', () => {
	it('aligns mesh spans, reuses freed ranges, and retains a buffer while another mesh uses it', () => {
		const buffer = { destroy: vi.fn() };
		const device = {
			limits: { maxBufferSize: 64 },
			queue: { writeBuffer: vi.fn() },
			createBuffer: vi.fn(() => buffer)
		};
		using arena = new GeometryArena(device, 32);
		const first = arena.upload(new Uint8Array(12), 12);
		const second = arena.upload(Uint8Array.of(1, 2, 3, 4, 5, 6), 8);

		expect(second.offset).toBe(16);
		expect(second.slab).toBe(first.slab);
		expect(device.queue.writeBuffer).toHaveBeenLastCalledWith(
			buffer,
			16,
			Uint8Array.of(1, 2, 3, 4, 5, 6, 0, 0)
		);

		arena.release(first);
		expect(buffer.destroy).not.toHaveBeenCalled();
		const replacement = arena.upload(new Uint8Array(12), 12);
		expect(replacement.offset).toBe(0);
		expect(device.createBuffer).toHaveBeenCalledTimes(1);

		arena.release(second);
		arena.release(replacement);
		expect(buffer.destroy).toHaveBeenCalledTimes(1);
	});
});
