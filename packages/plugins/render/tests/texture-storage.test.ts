import { describe, expect, it, vi } from 'vitest';

import { TextureStorage, type TextureCreation } from '../src/graphics/texture-storage';
import { TextureFilter, TextureWrap, type TextureAsset } from '../src/model';

const source: TextureAsset = {
	image: { width: 8, height: 8 } as ImageBitmap,
	wrapS: TextureWrap.Repeat,
	wrapT: TextureWrap.Repeat,
	minFilter: TextureFilter.LinearMipmapLinear,
	magFilter: TextureFilter.Linear
};

describe('shared texture storage', () => {
	it('evicts a rejected upload and retains its replacement when old owners release', async () => {
		let reject!: (error: Error) => void;
		const failed = new Promise<void>((_, fail) => {
			reject = fail;
		});
		const create = vi
			.fn((): TextureCreation<object> => ({ value: {} }))
			.mockReturnValueOnce({ value: {}, pending: failed });
		const destroy = vi.fn();
		const storage = new TextureStorage(create, destroy);
		const original = storage.acquire(source, true);
		const same = storage.acquire({ ...source, wrapS: TextureWrap.ClampToEdge }, true);
		expect(same).toBe(original);
		expect(create).toHaveBeenCalledTimes(1);

		reject(new Error('Invalid upload'));
		await expect(original.pending).rejects.toThrow('Invalid upload');
		const replacement = storage.acquire(source, true);
		const linear = storage.acquire(source, false);
		expect(replacement).not.toBe(original);
		expect(linear).not.toBe(replacement);
		storage.release(original);
		expect(destroy).not.toHaveBeenCalled();
		storage.release(same);
		expect(destroy).toHaveBeenCalledWith(original.value);
		expect(storage.find(source, true)).toBe(replacement);

		storage.release(replacement);
		storage.release(linear);
		expect(destroy).toHaveBeenCalledTimes(3);
	});
});
