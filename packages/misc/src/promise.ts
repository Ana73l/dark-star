/**
 * Checks whether a value implements a Promise-like interface.
 *
 * @param value - The value to test.
 * @returns True when `value` has a callable `then` method.
 *
 * @example
 * ```ts
 * if (isPromiseLike(result)) {
 * 	await result;
 * }
 * ```
 */
export const isPromiseLike = (value: unknown): value is PromiseLike<unknown> =>
	typeof (value as { then?: unknown })?.then === 'function';
