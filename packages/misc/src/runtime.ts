/**
 * Node-style dynamic import for environments where it's available.
 *
 * This is declared to avoid pulling in Node types for browser builds.
 */
declare const require: (id: string) => any;

/**
 * True when running in Deno.
 */
export const IS_DENO: boolean = typeof globalThis.Deno?.version?.deno === 'string';

/**
 * True when running in Node.js.
 *
 * @example
 * ```ts
 * if (IS_NODE) {
 * 	// Node-only code path
 * }
 * ```
 */
export const IS_NODE: boolean = !IS_DENO && !!globalThis.process?.versions?.node;
/**
 * True when running in Electron.
 */
export const IS_ELECTRON: boolean = !!globalThis.process?.versions?.electron;
/**
 * True when a global `Worker` constructor is available.
 */
export const HAS_WORKER_GLOBAL: boolean = typeof globalThis.Worker === 'function';
/**
 * True when running in a browser window context.
 */
export const IS_BROWSER: boolean = typeof globalThis.window !== 'undefined'
	&& typeof globalThis.document !== 'undefined';

export const hasWorkerScope = (): boolean =>
	!IS_BROWSER && typeof globalThis.postMessage === 'function' && 'onmessage' in globalThis;

/**
 * True when the current global scope provides the Web Worker messaging API.
 */
export const HAS_WORKER_SCOPE: boolean = hasWorkerScope();

export const getNodeBuiltinModule = <T>(name: string): T | undefined => {
	if (!IS_NODE) {
		return undefined;
	}

	return globalThis.process.getBuiltinModule?.(name)
		?? (typeof require === 'function' ? require(name) : undefined);
};

/**
 * True when running on the main thread.
 *
 * @example
 * ```ts
 * if (IS_MAIN_THREAD) {
 * 	initUI();
 * }
 * ```
 */
export const IS_MAIN_THREAD: boolean =
	IS_BROWSER ||
	(getNodeBuiltinModule<{ isMainThread: boolean }>('node:worker_threads')?.isMainThread ?? !HAS_WORKER_SCOPE);
/**
 * True when running in a worker context.
 *
 * This is the inverse of `IS_MAIN_THREAD`.
 */
export const IS_WORKER: boolean = !IS_MAIN_THREAD;
/**
 * The number of logical CPU cores reported by the runtime.
 * 
 * @example
 * ```ts
 * const threads = Math.max(1, CORES_COUNT - 1);
 * ```
 */
export const CORES_COUNT: number =
	getNodeBuiltinModule<{ cpus(): unknown[] }>('node:os')?.cpus()?.length ||
	globalThis.navigator?.hardwareConcurrency ||
	1;
