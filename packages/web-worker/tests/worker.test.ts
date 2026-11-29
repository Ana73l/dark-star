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

		class FakeWorker {
			public postMessage = vi.fn();
			public terminate = vi.fn();
			public addEventListener = vi.fn();

			constructor(source: unknown, options: unknown) {
				workerCtor(source, options);
			}
		}

		vi.stubGlobal('Worker', FakeWorker);

		const { WebWorker } = await resetWorkerModule();
		const handle = WebWorker.create('browser-worker.js', { name: 'ui', type: 'module' });

		expect(workerCtor).toHaveBeenCalledWith('browser-worker.js', {
			type: 'module',
			name: 'ui'
		});
		expect(handle.postMessage).toBeTypeOf('function');
		expect(handle.onMessage).toBeTypeOf('function');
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
	});
});
