import { assert } from '@dark-star/ecs';
import { describe, expect, it, vi } from 'vitest';

import type { BakedBones } from '../src/animation/baked-bones';
import { PaletteStorage } from '../src/graphics/palette-storage';

const bake = (): BakedBones => ({
	samples: new Float32Array(16),
	rowShift: 2,
	width: 4,
	height: 1,
	nodeOffsets: new Uint32Array(1),
	clips: new Map(),
	bounds: { min: [0, 0, 0], max: [1, 1, 1] }
});

const finish = <T>(upload: Generator<unknown, T>): T => {
	const step = upload.next();
	assert(step.done, 'Expected the texture to be ready');

	return step.value;
};

describe('shared animation palettes', () => {
	it('uploads once when two levels request a budget before either has uploaded', () => {
		const create = vi.fn(() => ({}));
		const destroy = vi.fn();
		const storage = new PaletteStorage(create, destroy);
		const source = bake();
		const base = storage.acquire(source);
		const far = storage.acquire(source);

		expect(base.next().value).toBe(source.samples.byteLength);
		expect(far.next().value).toBe(source.samples.byteLength);
		const first = finish(far);
		const second = finish(base);
		const third = finish(storage.acquire(source));

		expect(create).toHaveBeenCalledTimes(1);
		expect(first).toBe(second);
		expect(first).toBe(third);
		storage.release(second);
		storage.release(first);
		expect(destroy).not.toHaveBeenCalled();
		storage.release(third);
		expect(destroy).toHaveBeenCalledTimes(1);
		expect(destroy).toHaveBeenCalledWith(first.texture);

		const reloaded = storage.acquire(source);
		expect(reloaded.next().value).toBe(source.samples.byteLength);
		const fresh = finish(reloaded);
		expect(fresh.texture).not.toBe(first.texture);
		storage.release(fresh);
	});

	it('shares within a validation scope and waits for success across scopes', async () => {
		const source = bake();
		const gate = Promise.withResolvers<void>();
		let scope: Promise<void> | undefined = gate.promise;
		const storage = new PaletteStorage(
			() => ({}),
			vi.fn(),
			() => scope
		);
		const upload = storage.acquire(source);
		upload.next();
		const first = finish(upload);
		const second = finish(storage.acquire(source));

		scope = undefined;
		const pending = storage.acquire(source);
		const wait = pending.next().value;
		expect(wait).toBeInstanceOf(Promise);
		gate.resolve();
		await wait;
		const third = finish(pending);

		expect(first).toBe(second);
		expect(first).toBe(third);
		storage.release(first);
		storage.release(second);
		storage.release(third);
	});

	it('retries failed uploads without letting a late release evict the replacement', async () => {
		const source = bake();
		const gate = Promise.withResolvers<void>();
		let scope: Promise<void> | undefined = gate.promise;
		const storage = new PaletteStorage(
			() => ({}),
			vi.fn(),
			() => scope
		);
		const upload = storage.acquire(source);
		upload.next();
		const failed = finish(upload);

		scope = undefined;
		const retry = storage.acquire(source);
		const wait = retry.next().value;
		gate.reject(new Error('Invalid upload'));
		await wait;
		expect(retry.next().value).toBe(source.samples.byteLength);
		const replacement = finish(retry);
		storage.release(failed);

		const cached = finish(storage.acquire(source));
		expect(cached).toBe(replacement);
		storage.release(replacement);
		storage.release(cached);
	});
});
