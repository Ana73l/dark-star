import { assert, getNodeBuiltinModule, hasWorkerScope } from '@dark-star/misc';

type WorkerEvent = {
	type: string;
	data?: unknown;
	error?: unknown;
	target?: unknown;
	currentTarget?: unknown;
};

type WorkerScope = {
	postMessage: (message: unknown, transfer?: readonly unknown[]) => void;
	onmessage: ((event: WorkerEvent) => void) | null;
	onerror: ((event: WorkerEvent) => void) | null;
	addEventListener: (type: string, handler: (event: WorkerEvent) => void) => void;
	removeEventListener: (type: string, handler: (event: WorkerEvent) => void) => void;
	dispatchEvent: (event: WorkerEvent) => void;
};

type NodeWorkerScope = {
	isMainThread: boolean;
	parentPort: {
		postMessage(message: unknown, transfer?: readonly unknown[]): void;
		on(event: 'message' | 'error', listener: (value: unknown) => void): void;
	} | null;
};

/**
 * Ensures a WorkerGlobalScope-like API exists when running inside a Node.js worker.
 *
 * The implementation installs `postMessage`, `onmessage`, `onerror`, and a minimal
 * event target surface on `globalThis` to match browser worker expectations.
 * Returns the active messaging scope when called inside a worker.
 *
 * @example
 * ```ts
 * import { ensureWorkerScope } from '@dark-star/web-worker';
 *
 * ensureWorkerScope();
 * ```
 */
export const ensureWorkerScope = (): WorkerScope | undefined => {
	const scope = globalThis as unknown as WorkerScope;
	if (hasWorkerScope()) {
		return scope;
	}

	const workerThreads = getNodeBuiltinModule<NodeWorkerScope>('node:worker_threads');
	if (!workerThreads || workerThreads.isMainThread) {
		return undefined;
	}

	const port = workerThreads.parentPort;
	if (!port) {
		assert(false, 'Worker parentPort not available');
	}

	const listeners = new Map<string, Set<(event: WorkerEvent) => void>>();
	scope.onmessage = null;
	scope.onerror = null;

	scope.addEventListener = (type: string, handler: (event: WorkerEvent) => void): void => {
		let list = listeners.get(type);
		if (!list) {
			list = new Set();
			listeners.set(type, list);
		}
		list.add(handler);
	};

	scope.removeEventListener = (type: string, handler: (event: WorkerEvent) => void): void => {
		const list = listeners.get(type);
		if (list) {
			list.delete(handler);
		}
	};

	scope.dispatchEvent = (event: WorkerEvent): void => {
		event.target = event.currentTarget = scope;

		const onHandler = (scope as any)[`on${event.type}`];
		if (typeof onHandler === 'function') {
			onHandler.call(scope, event);
		}

		const list = listeners.get(event.type);
		if (!list) {
			return;
		}

		for (const handler of list) {
			handler.call(scope, event);
		}
	};

	scope.postMessage = (message: unknown, transfer?: readonly unknown[]): void => {
		port.postMessage(message, transfer);
	};

	port.on('message', (data) => {
		scope.dispatchEvent({ type: 'message', data });
	});
	port.on('error', (error) => {
		scope.dispatchEvent({ type: 'error', error });
	});

	return scope;
};

