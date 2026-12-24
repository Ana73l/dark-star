import { describe, expect, it, vi } from 'vitest';

import {
	SpriteTextures,
	TextureStorage,
	type TextureCreation
} from '../src/graphics/texture-storage';
import { TextureFilter, TextureWrap, type TextureAsset } from '../src/model';

const source: TextureAsset = {
	image: { width: 8, height: 8 } as ImageBitmap,
	wrapS: TextureWrap.Repeat,
	wrapT: TextureWrap.Repeat,
	minFilter: TextureFilter.LinearMipmapLinear,
	magFilter: TextureFilter.Linear
};

describe('shared texture storage', () => {
	it('uses one sprite reference per sheet and reuses a model texture with mipmaps', () => {
		const create = vi.fn(() => ({ value: {} }));
		const destroy = vi.fn();
		const storage = new TextureStorage(create, destroy);
		const model = storage.acquire(source, true);
		using sheets = new SpriteTextures(storage, 8);

		expect(sheets.get(source)).toBe(model.value);
		expect(sheets.get(source)).toBe(model.value);
		expect(create).toHaveBeenCalledOnce();
		expect(model.references).toBe(2);
		sheets.release(source);
		expect(destroy).not.toHaveBeenCalled();
		storage.release(model);
		expect(destroy).toHaveBeenCalledOnce();
	});

	it('isolates failed sheet uploads and retries only after unload', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		try {
			const create = vi
				.fn((): TextureCreation<object> => ({ value: {} }))
				.mockReturnValueOnce({
					value: {},
					pending: Promise.reject(new Error('Invalid upload'))
				});
			const destroy = vi.fn();
			const storage = new TextureStorage(create, destroy);
			using sheets = new SpriteTextures(storage, 8);
			const large = { ...source, image: { width: 9, height: 8 } as ImageBitmap };
			expect(sheets.get(large)).toBeUndefined();
			expect(sheets.get(large)).toBeUndefined();
			expect(create).not.toHaveBeenCalled();

			sheets.get(source);
			await expect(
				storage.find({ ...source, minFilter: TextureFilter.Nearest }, true)?.pending
			).rejects.toThrow('Invalid upload');
			expect(sheets.get(source)).toBeUndefined();
			expect(error).toHaveBeenCalledTimes(2);
			expect(destroy).toHaveBeenCalledOnce();

			sheets.release(source);
			expect(sheets.get(source)).toBeDefined();
			expect(create).toHaveBeenCalledTimes(2);
		} finally {
			error.mockRestore();
		}
	});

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
