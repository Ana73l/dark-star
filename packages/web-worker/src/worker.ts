import { assert, getNodeBuiltinModule, HAS_WORKER_GLOBAL, IS_NODE } from '@dark-star/misc';

/**
 * Identifier used to locate and load a worker script.
 *
 * Accepts URL strings, file paths, or objects that return a string via `toString`.
 *
 * @example
 * ```ts
 * const source: WorkerSource = new URL('./worker.js', import.meta.url);
 * ```
 */
export type WorkerSource = string | { toString(): string };

/**
 * Worker construction options with runtime-specific fields.
 *
 * - `name` labels the worker for debugging and profiling.
 * - `type` selects classic vs module worker behavior.
 * - `deno` passes Deno-specific options to the worker constructor.
 * - `node` spreads additional Node.js worker options into the constructor call.
 *
 * @example
 * ```ts
 * const options: WorkerOptions = { name: 'physics', type: 'module' };
 * ```
 */
export type WorkerOptions = {
	name?: string;
	type?: 'module' | 'classic';
	deno?: unknown;
	node?: Record<string, unknown>;
};

/**
 * Transfer list used with `postMessage`.
 *
 * Values are passed to the platform worker as-is. The caller controls the contents.
 *
 * @example
 * ```ts
 * const buffer = new ArrayBuffer(1024);
 * const transfer: TransferList = [buffer];
 * ```
 */
export type TransferList = readonly unknown[];

/**
 * Minimal, runtime-agnostic worker handle used by thread abstractions.
 *
 * Methods follow the common subset between browser workers and Node workers.
 */
export type WorkerHandle = {
	/**
	 * Sends a message to the worker.
	 *
	 * The optional `transfer` list is forwarded to the runtime.
	 */
	postMessage(message: unknown, transfer?: TransferList): void;
	/**
	 * Terminates the worker and releases resources.
	 */
	terminate(): void | Promise<void>;
	/**
	 * Registers a message handler.
	 */
	onMessage(handler: (data: unknown) => void): void;
	/**
	 * Registers an error handler.
	 */
	onError(handler: (error: unknown) => void): void;
	/** Registers an exit handler when the runtime reports worker exits. */
	onExit?(handler: (code: number) => void): void;
};

type WebWorkerLike = {
	postMessage: (message: unknown, transfer?: TransferList) => void;
	terminate: () => void;
	addEventListener: (event: string, handler: (event: any) => void) => void;
};

type NodeWorkerHandle = {
	postMessage(message: unknown, transfer?: TransferList): void;
	terminate(): Promise<number>;
	on(event: 'message' | 'error', handler: (value: unknown) => void): void;
	on(event: 'exit', handler: (code: number) => void): void;
};

/**
 * Browser worker implementation with a Web Worker-compatible API.
 */
export class WebWorker implements WorkerHandle {
	#worker: WebWorkerLike;

	/**
	 * @internal
	 * Wraps the handle created by {@link WebWorker.create}.
	 *
	 * @param worker - Browser worker handle supplied by the factory.
	 * @param factory - Private factory identity supplied during allocation.
	 */
	constructor(worker: WebWorkerLike, factory: never) {
		assert(factory === WebWorker.#fromHandle, 'Create browser workers through WebWorker.create()');

		this.#worker = worker;
	}

	static #fromHandle(worker: WebWorkerLike): WebWorker {
		return new WebWorker(worker, WebWorker.#fromHandle as never);
	}

	/**
	 * Creates a browser worker using `globalThis.Worker`.
	 *
	 * @example
	 * ```ts
	 * const worker = WebWorker.create(new URL('./worker.js', import.meta.url));
	 * ```
	 */
	static create(source: WorkerSource, options: WorkerOptions = {}): WebWorker {
		const WorkerCtor = globalThis.Worker;
		if (!WorkerCtor) {
			assert(false, 'Worker is not available in this runtime');
		}
		const workerSource =
			typeof source === 'string'
				? source
				: source.toString();
		const workerOptions: WorkerOptions = {
			type: options.type ?? 'module',
			name: options.name
		};
		if (options.deno !== undefined) {
			(workerOptions as Record<string, unknown>).deno = options.deno;
		}

		const worker = new WorkerCtor(workerSource, workerOptions);

		return WebWorker.#fromHandle(worker);
	}

	public postMessage(message: unknown, transfer?: TransferList): void {
		this.#worker.postMessage(message, transfer);
	}

	public terminate(): void {
		this.#worker.terminate();
	}

	public onMessage(handler: (data: unknown) => void): void {
		this.#worker.addEventListener('message', (event: any) => {
			handler(event.data);
		});
	}

	public onError(handler: (error: unknown) => void): void {
		this.#worker.addEventListener('error', (event: any) => {
			handler(event.error ?? event.message);
		});
	}
}

/**
 * Node.js worker implementation using `worker_threads`.
 */
export class NodeWorker implements WorkerHandle {
	#worker: NodeWorkerHandle;

	/**
	 * @internal
	 * Wraps the handle created by {@link NodeWorker.create}.
	 *
	 * @param worker - Node worker handle supplied by the factory.
	 * @param factory - Private factory identity supplied during allocation.
	 */
	constructor(worker: NodeWorkerHandle, factory: never) {
		assert(factory === NodeWorker.#fromHandle, 'Create Node workers through NodeWorker.create()');

		this.#worker = worker;
	}

	static #fromHandle(worker: NodeWorkerHandle): NodeWorker {
		return new NodeWorker(worker, NodeWorker.#fromHandle as never);
	}

	/**
	 * Creates a Node.js worker using `worker_threads.Worker`.
	 *
	 * @example
	 * ```ts
	 * const worker = NodeWorker.create(new URL('./worker.js', import.meta.url));
	 * ```
	 */
	static create(source: WorkerSource, options: WorkerOptions = {}): NodeWorker {
		const workerThreads = getNodeBuiltinModule<{
			Worker: new (source: WorkerSource, options: Record<string, unknown>) => NodeWorkerHandle;
		}>('node:worker_threads');
		assert(workerThreads, 'Node worker_threads is unavailable');

		const specifier = source.toString();
		const workerSource = /^(file|data):/.test(specifier) ? new globalThis.URL(specifier) : specifier;
		const worker = new workerThreads.Worker(workerSource, {
			name: options.name,
			...options.node
		});

		return NodeWorker.#fromHandle(worker);
	}

	public postMessage(message: unknown, transfer?: TransferList): void {
		this.#worker.postMessage(message, transfer);
	}

	public terminate(): void {
		this.#worker.terminate();
	}

	public onMessage(handler: (data: unknown) => void): void {
		this.#worker.on('message', handler);
	}

	public onError(handler: (error: unknown) => void): void {
		this.#worker.on('error', handler);
	}

	public onExit(handler: (code: number) => void): void {
		this.#worker.on('exit', handler);
	}
}

const RuntimeWorker = HAS_WORKER_GLOBAL
	? WebWorker
	: NodeWorker;

export default RuntimeWorker;

/**
 * Creates a worker for the current runtime.
 *
 * Chooses a browser worker when `Worker` is available, otherwise falls back to
 * Node.js when `IS_NODE` is true.
 *
 * @example
 * ```ts
 * const worker = createWorker(new URL('./worker.js', import.meta.url));
 * ```
 */
export const createWorker = (
	source: WorkerSource,
	options: WorkerOptions = {}
): WorkerHandle => {
	if (HAS_WORKER_GLOBAL || IS_NODE) {
		return RuntimeWorker.create(source, options);
	}

	assert(false, 'Unsupported worker runtime');
};
