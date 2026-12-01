import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@dark-star/web-worker', () => {
	type Request = { id: number; method: string; args: unknown[] };
	type WorkerRecord = {
		delayed: Request[];
		emit: (data: unknown) => void;
		emitError: (error: unknown) => void;
		handle: {
			postMessage: (data: unknown) => void;
			onMessage: (handler: (data: unknown) => void) => void;
			onError: (handler: (error: unknown) => void) => void;
			terminate: () => void;
		};
	};

	const workers: WorkerRecord[] = [];

	const createWorker = () => {
		let onMessage: (data: unknown) => void = () => undefined;
		let onError: (error: unknown) => void = () => undefined;
		const delayed: Request[] = [];

		const handle = {
			postMessage: (data: unknown) => {
				const request = data as Request;
				if (request.args.some((arg) => typeof arg === 'function')) {
					throw new Error('DataCloneError');
				}

				if (request.method === 'delay') {
					delayed.push(request);
					return;
				}

				if (request.method === 'fail') {
					onMessage({ id: request.id, ok: false, error: { message: 'fail' } });
					return;
				}

				onMessage({ id: request.id, ok: true, value: request.args });
			},
			onMessage: (handler: (data: unknown) => void) => {
				onMessage = handler;
			},
			onError: (handler: (error: unknown) => void) => {
				onError = handler;
			},
			terminate: vi.fn()
		};

		workers.push({
			delayed,
			emit: (data: unknown) => onMessage(data),
			emitError: (error: unknown) => onError(error),
			handle
		});

		return handle;
	};

	const flushAt = (index: number): void => {
		const worker = workers[index];
		if (!worker) {
			return;
		}

		const delayed = worker.delayed.splice(0, worker.delayed.length);
		for (let i = 0; i < delayed.length; i++) {
			const request = delayed[i];
			worker.emit({ id: request.id, ok: true, value: request.args });
		}
	};

	return {
		createWorker,
		ensureWorkerScope: () => undefined,
		__mock: { workers, flushAt }
	};
});

let threads: typeof import('@dark-star/threads');

beforeAll(async () => {
	threads = await import('@dark-star/threads');
});

describe('message helpers', () => {
	it('identifies thread requests', () => {
		expect(threads.isThreadRequest({ id: 1, method: 'add', args: [] })).toBe(true);
		expect(threads.isThreadRequest({})).toBe(false);
	});

	it('identifies thread responses', () => {
		expect(threads.isThreadResponse({ id: 1, ok: true, value: 1 })).toBe(true);
		expect(threads.isThreadResponse({ id: 1, ok: true })).toBe(false);
		expect(threads.isThreadResponse({ id: 1, ok: false, error: { message: 'bad' } })).toBe(true);
		expect(threads.isThreadResponse({ id: 1, ok: false, error: {} })).toBe(false);
		expect(threads.isThreadResponse({})).toBe(false);
	});

	it('serializes and deserializes errors', () => {
		const error = new Error('boom');
		error.name = 'BoomError';
		const serialized = threads.serializeError(error);
		const deserialized = threads.deserializeError(serialized);
		expect(deserialized.message).toBe('boom');
		expect(deserialized.name).toBe('BoomError');
	});
});

describe('api proxy', () => {
	it('memoizes method calls by property name', async () => {
		const calls: Array<{ method: string; args: unknown[] }> = [];
		const api = threads.createApiProxy<{ add: (a: number, b: number) => number}>((method, args) => {
			calls.push({ method, args });
			return Promise.resolve(args);
		});

		const first = api.add;
		const second = api.add;
		expect(first).toBe(second);

		await api.add(1, 2);
		expect(calls).toEqual([{ method: 'add', args: [1, 2] }]);
	});

	it('returns undefined for non-string properties', () => {
		const api = threads.createApiProxy((_method, _args) => Promise.resolve(undefined));
		expect(api[Symbol.iterator as unknown as keyof typeof api]).toBeUndefined();
	});

	it('is not thenable', async () => {
		let calls = 0;
		const api = threads.createApiProxy((_method, _args) => {
			calls++;
			return Promise.resolve(undefined);
		});

		const resolved = await Promise.resolve(api);
		expect(resolved).toBe(api);
		expect(calls).toBe(0);
		expect((api as Record<string, unknown>).then).toBeUndefined();
		expect((api as Record<string, unknown>).catch).toBeUndefined();
		expect((api as Record<string, unknown>).finally).toBeUndefined();
	});
});

describe('ThreadHandle', () => {
	it('calls methods and resolves responses', async () => {
		const thread = new threads.ThreadHandle('worker');
		const result = await thread.call('echo', [1, 2]);
		expect(result).toEqual([1, 2]);
	});

	it('rejects failed calls', async () => {
		const thread = new threads.ThreadHandle('worker');
		await expect(thread.call('fail', [])).rejects.toThrow('fail');
	});

	it('rejects pending calls on terminate', async () => {
		const thread = new threads.ThreadHandle('worker');
		const pending = thread.call('delay', []);
		thread.terminate();
		await expect(pending).rejects.toThrow('Thread terminated');
	});

	it('rejects when postMessage fails and keeps working', async () => {
		const thread = new threads.ThreadHandle('worker');
		await expect(thread.call('echo', [() => undefined])).rejects.toThrow('DataCloneError');
		await expect(thread.call('echo', [1, 2])).resolves.toEqual([1, 2]);
	});

	it('rejects malformed responses instead of hanging', async () => {
		const webWorker = await import('@dark-star/web-worker') as unknown as {
			__mock: { workers: Array<{ emit: (data: unknown) => void }> };
		};

		const thread = new threads.ThreadHandle('worker');
		const pending = thread.call('delay', []);
		const worker = webWorker.__mock.workers[webWorker.__mock.workers.length - 1];
		worker.emit({ id: 1, ok: true });
		await expect(pending).rejects.toThrow('Malformed thread response');
	});

	it('is not thenable via the api proxy', async () => {
		const thread = new threads.ThreadHandle('worker');
		const spy = vi.spyOn(thread, 'call');

		const resolved = await Promise.resolve(thread.api);
		expect(resolved).toBe(thread.api);
		expect(spy).not.toHaveBeenCalled();

		thread.terminate();
	});
});

describe('ThreadPool', () => {
	it('queues calls when threads are busy', async () => {
		const webWorker = await import('@dark-star/web-worker') as unknown as {
			__mock: { workers: unknown[]; flushAt: (index: number) => void };
		};

		const pool = new threads.ThreadPool('worker', {}, { threadCount: 2 });
		const startIndex = webWorker.__mock.workers.length - pool.threads;

		const first = pool.call('delay', [1]);
		const second = pool.call('delay', [2]);
		const third = pool.call('echo', [3]);

		expect(pool.busy).toBe(2);
		expect(pool.queueLength).toBe(1);

		for (let i = 0; i < pool.threads; i++) {
			webWorker.__mock.flushAt(startIndex + i);
		}

		await expect(first).resolves.toEqual([1]);
		await expect(second).resolves.toEqual([2]);
		await expect(third).resolves.toEqual([3]);

		expect(pool.isIdle()).toBe(true);
	});

	it('all waits for idle and dispatches to all threads', async () => {
		const pool = new threads.ThreadPool('worker', {}, { threadCount: 2 });
		const results = await pool.all('echo', [7]);
		expect(results).toEqual([[7], [7]]);
		expect(await pool.all('echo', (index) => [index])).toEqual([[0], [1]]);
	});

	it('waits for preexisting work before preparing and dispatching a broadcast', async () => {
		const { workers, flushAt } = (await import('@dark-star/web-worker') as unknown as {
			__mock: { workers: unknown[]; flushAt: (index: number) => void };
		}).__mock;
		using pool = new threads.ThreadPool('worker', {}, { threadCount: 2 });
		const first = workers.length - pool.threads;
		const pending = pool.call('delay', ['first']);
		const prepare = vi.fn((worker: number) => [worker]);
		const broadcast = pool.all('echo', prepare);

		expect(pool.isBusy()).toBe(true);
		expect(pool.free).toBe(1);
		expect(prepare).not.toHaveBeenCalled();
		flushAt(first);
		await expect(pending).resolves.toEqual(['first']);
		await expect(broadcast).resolves.toEqual([[0], [1]]);
		expect(prepare.mock.calls).toEqual([[0], [1]]);
		expect(pool.free).toBe(2);
	});

	it('releases all broadcast slots when preparing one worker argument throws', async () => {
		using pool = new threads.ThreadPool('worker', {}, { threadCount: 2 });
		const prepare = vi.fn((worker: number) => {
			if (worker === 0) {
				throw new Error('invalid arguments');
			}
			return [worker];
		});

		await expect(pool.all('echo', prepare)).rejects.toThrow('invalid arguments');
		expect(prepare.mock.calls).toEqual([[0], [1]]);
		expect(pool.isIdle()).toBe(true);
		expect(pool.free).toBe(2);
		await expect(pool.all('echo', ['next'])).resolves.toEqual([['next'], ['next']]);
	});

	it('all acts as a barrier', async () => {
		const webWorker = await import('@dark-star/web-worker') as unknown as {
			__mock: { workers: unknown[]; flushAt: (index: number) => void };
		};

		const pool = new threads.ThreadPool('worker', {}, { threadCount: 2 });
		const startIndex = webWorker.__mock.workers.length - pool.threads;

		const wave = pool.all('delay', [1]);
		const queued = pool.call('echo', [2]);

		expect(pool.queueLength).toBe(1);

		for (let i = 0; i < pool.threads; i++) {
			webWorker.__mock.flushAt(startIndex + i);
		}

		await expect(wave).resolves.toEqual([[1], [1]]);
		await expect(queued).resolves.toEqual([2]);
	});

	it('keeps a failed barrier active until the other worker finishes', async () => {
		const { workers, flushAt } = (await import('@dark-star/web-worker') as unknown as {
			__mock: {
				workers: Array<{ delayed: Array<{ id: number }>; emit: (data: unknown) => void }>;
				flushAt: (index: number) => void;
			};
		}).__mock;
		using pool = new threads.ThreadPool('worker', {}, { threadCount: 2 });
		const start = workers.length - pool.threads;
		const wave = expect(pool.all('delay', [1])).rejects.toThrow('failed response');
		const queued = pool.call('echo', [2]);
		const failed = workers[start];
		failed.emit({ id: failed.delayed[0].id, ok: false, error: { message: 'failed response' } });

		try {
			await new Promise<void>((resolve) => setImmediate(resolve));
			expect(pool.queueLength).toBe(1);
		} finally {
			flushAt(start + 1);
			await wave;
			await expect(queued).resolves.toEqual([2]);
		}
	});

	it('releases busy slots when handle.call throws synchronously', async () => {
		const spy = vi.spyOn(threads.ThreadHandle.prototype, 'call')
			.mockImplementation(() => {
				throw new Error('sync failure');
			});

		const pool = new threads.ThreadPool('worker', {}, { threadCount: 1 });
		await expect(pool.call('echo', [1])).rejects.toThrow('sync failure');
		expect(pool.busy).toBe(0);
		expect(pool.queueLength).toBe(0);

		spy.mockRestore();
	});

	it('pool api is not thenable', async () => {
		const pool = new threads.ThreadPool('worker', {}, { threadCount: 1 });
		const resolved = await Promise.resolve(pool.api);
		expect(resolved).toBe(pool.api);
		expect((pool.api as Record<string, unknown>).then).toBeUndefined();
		pool.terminate();
	});

	it('respawns workers after errors', async () => {
		const webWorker = await import('@dark-star/web-worker') as unknown as {
			__mock: { workers: Array<{ emitError: (error: unknown) => void }> };
		};

		const pool = new threads.ThreadPool('worker', {}, { threadCount: 1 });
		const startCount = webWorker.__mock.workers.length;
		const worker = webWorker.__mock.workers[startCount - 1];

		worker.emitError(new Error('boom'));

		expect(webWorker.__mock.workers.length).toBe(startCount + 1);
		await expect(pool.call('echo', [3])).resolves.toEqual([3]);
	});

	it('settles active, queued, and broadcast work when a worker fails with respawn disabled', async () => {
		const { workers } = (await import('@dark-star/web-worker') as unknown as {
			__mock: { workers: Array<{ emitError: (error: unknown) => void }> };
		}).__mock;
		using pool = new threads.ThreadPool('worker', {}, { threadCount: 1, respawn: false });
		const workerCount = workers.length;
		const pending = pool.call('delay', []);
		const queued = pool.call('echo', [1]);
		const prepare = vi.fn(() => []);
		const broadcast = pool.all('echo', prepare);
		const outcomes = Promise.allSettled([pending, queued, broadcast]);
		workers.at(-1)!.emitError(new Error('worker went away'));

		const [activeResult, queuedResult, broadcastResult] = await outcomes;
		expect(activeResult).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ message: 'worker went away' }) });
		expect(queuedResult).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ message: 'Thread pool terminated' }) });
		expect(broadcastResult).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ message: 'Thread pool has been terminated' }) });
		expect(prepare).not.toHaveBeenCalled();
		expect(workers).toHaveLength(workerCount);
		expect(pool.queueLength).toBe(0);
		await expect(pool.waitForIdle()).resolves.toBeUndefined();
	});
});
