import { describe, expect, it, vi } from 'vitest';

import { GeometryArena } from '../src/graphics/geometry-arena';

const arenaStorage = (maxBufferSize: number) => ({
	maxBufferSize,
	write: vi.fn(),
	create: vi.fn((_size: number) => ({ destroy: vi.fn() })),
	destroy: (buffer: { destroy(): void }) => buffer.destroy()
});

describe('shared mesh buffers', () => {
	it('aligns mesh spans, reuses freed ranges, and retains a buffer while another mesh uses it', () => {
		const storage = arenaStorage(64);
		using arena = new GeometryArena(storage);
		const first = arena.upload(new Uint8Array(12), 12);
		const second = arena.upload(Uint8Array.of(1, 2, 3, 4, 5, 6), 8);
		const { buffer } = first.slab;

		expect(second.offset).toBe(16);
		expect(second.slab).toBe(first.slab);
		expect(storage.write).toHaveBeenLastCalledWith(
			buffer,
			16,
			Uint8Array.of(1, 2, 3, 4, 5, 6, 0, 0)
		);

		arena.release(first);
		expect(buffer.destroy).not.toHaveBeenCalled();
		const replacement = arena.upload(new Uint8Array(12), 12);
		expect(replacement.offset).toBe(0);
		expect(storage.create).toHaveBeenCalledTimes(1);

		arena.release(second);
		arena.release(replacement);
		expect(buffer.destroy).toHaveBeenCalledTimes(1);
	});

	it('reuses space released from a previously full shared slab', () => {
		const storage = arenaStorage(64);
		using arena = new GeometryArena(storage);
		const first = arena.upload(new Uint8Array(32), 4);
		const second = arena.upload(new Uint8Array(32), 4);
		const third = arena.upload(new Uint8Array(40), 4);
		expect(first.slab).toBe(second.slab);
		expect(third.slab).not.toBe(first.slab);

		arena.release(first);
		const reused = arena.upload(new Uint8Array(32), 4);
		expect(reused.slab).toBe(second.slab);
		expect(reused.offset).toBe(0);
		expect(second.offset).toBe(32);
		expect(storage.create).toHaveBeenCalledTimes(2);
	});

	it('uses exact-size buffers for large uploads and destroys them independently', () => {
		const storage = arenaStorage(1024 * 1024);
		using arena = new GeometryArena(storage);
		const shared = arena.upload(new Uint8Array(4), 4);
		const dedicated = arena.upload(new Uint8Array(256 * 1024), 4);
		const larger = arena.upload(new Uint8Array(256 * 1024 + 1), 4);
		const additional = arena.upload(new Uint8Array(4), 4);
		expect(dedicated.offset).toBe(0);
		expect(larger.offset).toBe(0);
		expect(additional.slab).toBe(shared.slab);
		expect(storage.create.mock.calls).toEqual([[256 * 1024], [256 * 1024], [256 * 1024 + 4]]);

		arena.release(dedicated);
		expect(dedicated.slab.buffer.destroy).toHaveBeenCalledTimes(1);
		expect(shared.slab.buffer.destroy).not.toHaveBeenCalled();
		arena[Symbol.dispose]();
		expect(dedicated.slab.buffer.destroy).toHaveBeenCalledTimes(1);
		expect(shared.slab.buffer.destroy).toHaveBeenCalledTimes(1);
		expect(larger.slab.buffer.destroy).toHaveBeenCalledTimes(1);
	});
});
