import { afterEach, describe, expect, it, vi } from 'vitest';
const resetWorkerModule = async () => {
	vi.resetModules();
	return import('../src/worker');
};

const resetScopeModule = async () => {
	vi.resetModules();
	return import('../src/worker-scope');
};

afterEach(() => {
	vi.clearAllMocks();
	vi.doUnmock('@dark-star/misc');
	vi.unstubAllGlobals();
});

const isBrowser = typeof window !== 'undefined'
	&& typeof document !== 'undefined';

describe('web-worker', () => {
	it('creates a WebWorker when Worker global is available', async () => {
		const workerCtor = vi.fn();
		const postMessage = vi.fn();
		const terminate = vi.fn();
		const listeners = new Map<string, (event: unknown) => void>();

		class FakeWorker {
			public postMessage = postMessage;
			public terminate = terminate;

			constructor(source: unknown, options: unknown) {
				workerCtor(source, options);
			}

			public addEventListener(type: string, handler: (event: unknown) => void): void {
				listeners.set(type, handler);
			}
		}

		vi.stubGlobal('Worker', FakeWorker);

		const { WebWorker } = await resetWorkerModule();
		const source = new URL('https://example.test/browser-worker.js');
		const permissions = { permissions: 'none' } as const;
		const handle = WebWorker.create(source, { name: 'ui', deno: permissions });

		expect(workerCtor).toHaveBeenCalledWith(source.href, {
			type: 'module',
			name: 'ui',
			deno: permissions
		});

		const receive = vi.fn();
		const onError = vi.fn();
		const bytes = new ArrayBuffer(4);
		const failure = new Error('worker failed');
		handle.onMessage(receive);
		handle.onError(onError);
		handle.postMessage({ bytes }, [bytes]);
		listeners.get('message')?.({ data: { ready: true } });
		listeners.get('error')?.({ error: failure, message: 'fallback' });
		listeners.get('error')?.({ message: 'no error object' });
		handle.terminate();

		expect(postMessage).toHaveBeenCalledWith({ bytes }, [bytes]);
		expect(receive.mock.calls).toEqual([[{ ready: true }]]);
		expect(onError.mock.calls).toEqual([[failure], ['no error object']]);
		expect(terminate).toHaveBeenCalledTimes(1);
	});

	it('reports unsupported runtimes and missing browser worker constructors', async () => {
		vi.stubGlobal('Worker', undefined);
		vi.doMock('@dark-star/misc', async (importOriginal) => ({
			...await importOriginal<typeof import('@dark-star/misc')>(),
			HAS_WORKER_GLOBAL: false,
			IS_NODE: false
		}));

		const { createWorker, WebWorker } = await resetWorkerModule();
		expect(() => createWorker('worker.js')).toThrow('Unsupported worker runtime');
		expect(() => WebWorker.create('worker.js')).toThrow('Worker is not available');
	});

	it.runIf(!isBrowser)('creates a NodeWorker when Worker global is not available', async () => {
		const workerCtor = vi.fn();
		class FakeNodeWorker {
			public postMessage = vi.fn();
			public terminate = vi.fn().mockResolvedValue(0);

			public on(_event: string, _handler: (value: unknown) => void): void {}

			constructor(source: unknown, options: unknown) {
				workerCtor(source, options);
			}
		}

		vi.doMock('@dark-star/misc', async (importOriginal) => ({
			...await importOriginal<typeof import('@dark-star/misc')>(),
			getNodeBuiltinModule: () => ({ Worker: FakeNodeWorker })
		}));

		const { NodeWorker } = await resetWorkerModule();
		const handle = NodeWorker.create('./node-worker.js', {
			name: 'node',
			type: 'module',
			node: { resourceLimits: { maxOldGenerationSizeMb: 64 } }
		});

		expect(workerCtor).toHaveBeenCalledWith('./node-worker.js', {
			name: 'node',
			resourceLimits: { maxOldGenerationSizeMb: 64 }
		});
		expect(handle.postMessage).toBeTypeOf('function');
		expect(handle.onMessage).toBeTypeOf('function');
	});

	it.runIf(!isBrowser)('installs a worker-like global scope in Node.js workers', async () => {
		const postMessageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'postMessage');
		const onMessageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'onmessage');
		if ((postMessageDescriptor && !postMessageDescriptor.configurable)
			|| (onMessageDescriptor && !onMessageDescriptor.configurable)) {
			return;
		}

		const portHandlers: Record<string, (value: unknown) => void> = {};
		const parentPort = {
			postMessage: vi.fn(),
			on: (event: string, handler: (value: unknown) => void) => {
				portHandlers[event] = handler;
			}
		};

		vi.doMock('@dark-star/misc', async (importOriginal) => ({
			...await importOriginal<typeof import('@dark-star/misc')>(),
			getNodeBuiltinModule: () => ({ isMainThread: false, parentPort })
		}));

		for (const name of ['postMessage', 'onmessage', 'onerror', 'addEventListener', 'removeEventListener', 'dispatchEvent']) {
			vi.stubGlobal(name, undefined);
		}

		const { ensureWorkerScope } = await resetScopeModule();
		const scope = ensureWorkerScope()!;
		expect(scope).toBe(globalThis);
		expect(ensureWorkerScope()).toBe(scope);

		const onMessage = vi.fn();
		const listener = vi.fn();
		scope.onmessage = onMessage;
		scope.addEventListener('message', listener);

		portHandlers.message?.('payload');
		scope.postMessage('out', []);

		expect(onMessage).toHaveBeenCalled();
		expect(listener).toHaveBeenCalled();
		expect(parentPort.postMessage).toHaveBeenCalledWith('out', []);

		scope.removeEventListener('missing', listener);
		scope.removeEventListener('message', listener);
		const failure = new Error('port failed');
		const onError = vi.fn();
		scope.onerror = onError;
		portHandlers.message('after removal');
		portHandlers.error(failure);

		expect(listener).toHaveBeenCalledTimes(1);
		expect(onMessage).toHaveBeenLastCalledWith(expect.objectContaining({ data: 'after removal', target: scope }));
		expect(onError.mock.calls).toEqual([[expect.objectContaining({ error: failure, currentTarget: scope })]]);
	});

	it.each([true, false])('handles missing Node.js worker ports with isMainThread=%s', async (isMainThread) => {
		vi.doMock('@dark-star/misc', async (importOriginal) => ({
			...await importOriginal<typeof import('@dark-star/misc')>(),
			hasWorkerScope: () => false,
			getNodeBuiltinModule: () => ({ isMainThread, parentPort: null })
		}));

		const { ensureWorkerScope } = await resetScopeModule();
		if (isMainThread) {
			expect(ensureWorkerScope()).toBeUndefined();
		} else {
			expect(ensureWorkerScope).toThrow('Worker parentPort not available');
		}
	});
});
