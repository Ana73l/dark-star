import { afterEach, describe, expect, it, vi } from 'vitest';

import type { GraphicsBackend, ModelUpload } from '../src/graphics/frame';
import { ModelUploads } from '../src/graphics/model-uploads';
import type { ModelAsset } from '../src/model';

const graphics = (prepare: GraphicsBackend['prepare']): GraphicsBackend => ({
	prepare,
	draw: vi.fn(() => true),
	release: vi.fn(),
	releaseView: vi.fn(),
	[Symbol.dispose]: vi.fn()
});

afterEach(() => vi.restoreAllMocks());

describe('streaming model uploads', () => {
	it('keeps partially uploaded models invisible and leaves room for an oversized upload', () => {
		vi.spyOn(performance, 'now').mockReturnValue(0);
		const asset = {} as ModelAsset;
		const uploaded = vi.fn();
		const backend = graphics(function* (): ModelUpload {
			yield 3 * 1024 * 1024;
			uploaded('geometry');
			yield 8 * 1024 * 1024;
			uploaded('texture');
		});
		const uploads = new ModelUploads(backend);

		expect(uploads.ready(asset)).toBe(false);
		expect(uploads.advance()).toBe(false);
		expect(uploaded.mock.calls).toEqual([['geometry']]);
		expect(uploads.ready(asset)).toBe(false);
		expect(uploads.advance()).toBe(true);
		expect(uploaded.mock.calls).toEqual([['geometry'], ['texture']]);
		expect(uploads.ready(asset)).toBe(true);
		expect(uploads.advance()).toBe(false);
	});

	it('uploads another model while a pipeline compiles and discards a canceled job', async () => {
		vi.spyOn(performance, 'now').mockReturnValue(0);
		const waiting = {} as ModelAsset;
		const immediate = {} as ModelAsset;
		const pipeline = Promise.withResolvers<void>();
		const uploaded = vi.fn();
		const backend = graphics(function* (model): ModelUpload {
			if (model === waiting) {
				yield pipeline.promise;
			}

			yield 16;
			uploaded(model);
		});
		const uploads = new ModelUploads(backend);

		expect(uploads.ready(waiting)).toBe(false);
		expect(uploads.ready(immediate)).toBe(false);
		expect(uploads.advance()).toBe(true);
		expect(uploads.ready(immediate)).toBe(true);
		expect(uploaded.mock.calls).toEqual([[immediate]]);

		uploads.release(waiting);
		pipeline.resolve();
		await pipeline.promise;
		expect(uploads.advance()).toBe(false);
		expect(backend.release).toHaveBeenCalledWith(waiting);
		expect(uploaded.mock.calls).toEqual([[immediate]]);
	});

	it('publishes a validated upload while rejecting a failed upload from the same tick', async () => {
		vi.spyOn(performance, 'now').mockReturnValue(0);
		const report = vi.spyOn(console, 'error').mockImplementation(() => {});
		const rejected = {} as ModelAsset;
		const accepted = {} as ModelAsset;
		const invalid = Promise.withResolvers<void>();
		const valid = Promise.withResolvers<void>();
		const backend = graphics(function* (): ModelUpload {
			yield 16;
		});
		backend.beginUploadScope = vi
			.fn()
			.mockReturnValueOnce(() => invalid.promise)
			.mockReturnValueOnce(() => valid.promise);
		backend.publishUpload = vi.fn();
		const uploads = new ModelUploads(backend);

		expect(uploads.ready(rejected)).toBe(false);
		expect(uploads.ready(accepted)).toBe(false);
		expect(uploads.advance()).toBe(false);
		expect(uploads.ready(accepted)).toBe(false);
		expect(backend.publishUpload).not.toHaveBeenCalled();

		const error = new Error('Invalid texture upload');
		invalid.reject(error);
		valid.resolve();
		await Promise.allSettled([invalid.promise, valid.promise]);
		expect(uploads.advance()).toBe(true);
		expect(uploads.advance()).toBe(false);
		expect(uploads.ready(rejected)).toBe(false);
		expect(uploads.ready(accepted)).toBe(true);
		expect(backend.publishUpload).toHaveBeenCalledTimes(1);
		expect(backend.publishUpload).toHaveBeenCalledWith(accepted);
		expect(backend.release).toHaveBeenCalledTimes(1);
		expect(backend.release).toHaveBeenCalledWith(rejected);
		expect(report).toHaveBeenCalledWith('Could not prepare a render model', error);
	});
});
