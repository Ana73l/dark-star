/**
 * Wire format for a thread request.
 *
 * Each request includes a monotonically increasing `id` used to match the
 * corresponding response. The `method` maps to a function name exposed by
 * the worker, and `args` carries the positional arguments.
 *
 * @example
 * ```ts
 * const request: ThreadRequest = {
 * 	id: 1,
 * 	method: 'add',
 * 	args: [1, 2]
 * };
 * ```
 *
 * ```js
 * const request = { id: 1, method: 'add', args: [1, 2] };
 * ```
 */
export type ThreadRequest = {
	id: number;
	method: string;
	args: unknown[];
};

/**
 * Serialized error payload for cross-thread responses.
 *
 * Includes `message` plus optional `name` and `stack` fields when available.
 */
export type ThreadError = {
	message: string;
	name?: string;
	stack?: string;
};

/**
 * Wire format for a thread response.
 *
 * A response preserves the request `id` and indicates success via `ok`.
 * Success responses store `value`, while failure responses store `error`.
 *
 * @example
 * ```ts
 * const ok: ThreadResponse = { id: 1, ok: true, value: 3 };
 * const err: ThreadResponse = { id: 1, ok: false, error: { message: 'fail' } };
 * ```
 *
 * ```js
 * const ok = { id: 1, ok: true, value: 3 };
 * const err = { id: 1, ok: false, error: { message: 'fail' } };
 * ```
 */
export type ThreadResponse =
	| { id: number; ok: true; value: unknown }
	| { id: number; ok: false; error: ThreadError };

const hasOwn = (value: object, key: string): boolean =>
	Object.prototype.hasOwnProperty.call(value, key);

const isThreadError = (value: unknown): value is ThreadError => {
	if (!value || typeof value !== 'object') {
		return false;
	}

	const error = value as ThreadError;
	return typeof error.message === 'string';
};

/**
 * Type guard for thread requests.
 *
 * @param data - Candidate payload.
 * @returns True when the payload matches ThreadRequest.
 */
export const isThreadRequest = (data: unknown): data is ThreadRequest => {
	if (!data || typeof data !== 'object') {
		return false;
	}

	const request = data as ThreadRequest;
	return typeof request.id === 'number'
		&& typeof request.method === 'string'
		&& Array.isArray(request.args);
};

/**
 * Type guard for thread responses.
 *
 * @param data - Candidate payload.
 * @returns True when the payload matches ThreadResponse.
 */
export const isThreadResponse = (data: unknown): data is ThreadResponse => {
	if (!data || typeof data !== 'object') {
		return false;
	}

	const response = data as ThreadResponse;
	if (typeof response.id !== 'number' || typeof response.ok !== 'boolean') {
		return false;
	}

	if (response.ok) {
		return hasOwn(response, 'value');
	}

	return hasOwn(response, 'error') && isThreadError((response as { error: unknown }).error);
};

/**
 * Serializes unknown errors into a transferable payload.
 *
 * @param error - Error value to serialize.
 * @returns ThreadError payload.
 */
export const serializeError = (error: unknown): ThreadError => {
	if (error instanceof Error) {
		return {
			name: error.name,
			message: error.message,
			stack: error.stack
		};
	}

	return { message: String(error) };
};

/**
 * Deserializes a thread error payload into an Error instance.
 *
 * @param payload - Serialized error payload.
 * @returns Error instance with restored name and stack when available.
 */
export const deserializeError = (payload: ThreadError): Error => {
	const error = new Error(payload.message);
	if (payload.name) {
		error.name = payload.name;
	}
	if (payload.stack) {
		error.stack = payload.stack;
	}
	return error;
};
