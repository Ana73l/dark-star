import { describe, expect, it } from 'vitest';
import { IS_NODE } from '@dark-star/misc';

import { ThreadHandle, ThreadPool } from '@dark-star/threads';

const describeNode = IS_NODE ? describe : describe.skip;

describeNode('ThreadHandle integration', () => {
	it('rejects in-flight and queued calls when a stateful worker exits cleanly', async () => {
		using pool = new ThreadPool(
			new URL('./fixtures/counter-worker.mjs', import.meta.url),
			{ type: 'module' },
			{ threadCount: 1, respawn: false }
		);
		const running = expect(pool.call('exit')).rejects.toThrow('Worker exited with code 0');
		const queued = expect(pool.call('inc')).rejects.toThrow('Thread pool terminated');

		await Promise.all([running, queued, pool.waitForIdle()]);
		expect(pool.isTerminated).toBe(true);
	});

	it('binds class methods and transfers buffers', async () => {
		const thread = new ThreadHandle(
			new URL('./fixtures/counter-worker.mjs', import.meta.url),
			{ type: 'module' }
		);

		try {
			await expect(thread.api.inc()).resolves.toBe(1);
			await expect(thread.api.inc()).resolves.toBe(2);
			await expect(thread.api.inc()).resolves.toBe(3);

			const buffer = await thread.api.makeBuffer(16);
			expect(buffer).toBeInstanceOf(ArrayBuffer);
			expect((buffer as ArrayBuffer).byteLength).toBe(16);

			const detached = await thread.api.wasDetached();
			expect(detached).toBe(true);
		} finally {
			thread.terminate();
		}
	});
});
