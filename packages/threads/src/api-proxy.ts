import type { ThreadApiProxy } from './thread-handle';

/**
 * Callback that dispatches a method call to a remote worker.
 */
type CallMethod = (method: string, args: unknown[]) => Promise<unknown>;

/**
 * Builds a proxy object that turns property access into async calls.
 *
 * Each property lookup is cached to avoid allocating new functions.
 * Symbol keys return `undefined` to avoid accidental Promise-like behavior.
 * The proxy also blocks `then`, `catch`, and `finally` so it is never thenable.
 *
 * @param call - Callback that sends a request to the worker.
 * @returns Proxy API surface.
 *
 * @example
 * ```ts
 * const api = createApiProxy((method, args) => {
 * 	return send({ method, args });
 * });
 *
 * await api.doWork(1, 2, 3);
 * ```
 */
export const createApiProxy = <TApi extends Record<string, unknown>>(
	call: CallMethod
): ThreadApiProxy<TApi> => {
	const cache: Record<string, ((...args: unknown[]) => Promise<unknown>) | undefined> = Object.create(null);
	const handler = {
		get: (_target: object, prop: string | symbol): unknown => {
			if (typeof prop !== 'string') {
				return undefined;
			}

			if (prop === 'then' || prop === 'catch' || prop === 'finally') {
				return undefined;
			}

			const method = (cache[prop] ??= (...args: unknown[]) => call(prop, args));
			return method;
		},
		set: () => false,
		defineProperty: () => false,
		deleteProperty: () => false
	};

	return new Proxy(Object.create(null), handler);
};
