/**
 * Asserts that a condition is falsy and always throws.
 *
 * Intended for unreachable code paths so the type system treats them as `never`.
 *
 * @param expression - The value to assert (must be `false` for this overload).
 * @param error - Optional error message or Error instance to throw.
 *
 * @example
 * ```ts
 * function unreachable(value: never): never {
 * 	// Makes the intent explicit and narrows the type to never.
 * 	assert(false, `Unexpected value: ${value}`);
 * }
 * ```
 *
 */
export function assert(expression: false, error?: string | Error): never;
/**
 * Asserts that a condition is truthy and narrows the type when it is.
 *
 * This is the standard assertion overload used for runtime guards that also
 * serve as type guards.
 *
 * @param expression - The value to assert.
 * @param error - Optional error message or Error instance to throw.
 *
 * @example
 * ```ts
 * const value: string | null = getValue();
 * assert(value, 'Value is required');
 * // value is now string
 * ```
 *
 */
export function assert(expression: unknown, error?: string | Error): asserts expression;
/**
 * Asserts that a condition is truthy and throws an Error when it is not.
 *
 * Prefer passing an Error instance to preserve stack/cause, or a
 * string for short messages.
 *
 * @param expression - The value to assert.
 * @param error - Optional error message or Error instance to throw.
 *
 * @example
 * ```ts
 * assert(Array.isArray(items), 'Expected items to be an array');
 * ```
 *
 */
export function assert(expression: unknown, error?: string | Error): asserts expression {
	if (!expression) {
		const err = error instanceof Error ? error : new Error(error);
		throw err;
	}
}
