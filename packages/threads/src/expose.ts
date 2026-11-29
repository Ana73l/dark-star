import { assert } from '@dark-star/misc';
import type { PickFunctions, RemoveNeverKeys } from '@dark-star/misc';
import { ensureWorkerScope } from '@dark-star/web-worker';
import type { TransferList } from '@dark-star/web-worker';

import { isThreadRequest, serializeError } from './message';
import type { ThreadResponse } from './message';

type ThreadMethods<T extends object> = RemoveNeverKeys<PickFunctions<T>>;

/**
 * Callable methods exposed by a worker API.
 *
 * @typeParam T - Object registered with the worker.
 */
export type ExposedThreadApi<T extends object> = {
	[Name in keyof ThreadMethods<T>]: ThreadMethods<T>[Name];
};

export type TransferableResult<T = unknown> = {
	value: T;
	transfer: TransferList;
};

type WorkerMessenger = {
	postMessage(message: unknown, transfer?: TransferList): void;
	onMessage(handler: (data: unknown) => void): void;
};

/**
 * Returns the worker messenger for the current runtime.
 *
 * @returns WorkerMessenger for the active worker scope.
 */
const createWorkerMessenger = (): WorkerMessenger => {
	const scope = ensureWorkerScope();
	assert(scope, 'Unsupported worker runtime');

	return {
		postMessage: (message, transfer) => scope.postMessage(message, transfer),
		onMessage: (handler) => {
			scope.onmessage = (event) => handler(event.data);
		}
	};
};

/**
 * Sends a response to the caller.
 *
 * @param messenger - Response transport.
 * @param response - Response payload.
 */
const sendResponse = (
	messenger: WorkerMessenger,
	response: ThreadResponse,
	transfer?: TransferList
): void => {
	messenger.postMessage(response, transfer);
};

const isTransferableResult = (value: unknown): value is TransferableResult => {
	if (!value || typeof value !== 'object') {
		return false;
	}

	const candidate = value as TransferableResult;
	return Array.isArray(candidate.transfer) && Object.prototype.hasOwnProperty.call(candidate, 'value');
};

/**
 * Collects function handlers from an object and its prototype chain.
 *
 * @param api - API object to scan.
 * @returns Map of method names to handlers.
 */
const collectHandlers = (api: object): Record<string, (...args: unknown[]) => unknown> => {
	const handlers: Record<string, (...args: any[]) => any> = Object.create(null);

	const ownKeys = Object.keys(api as Record<string, unknown>);
	for (let i = 0; i < ownKeys.length; i++) {
		const key = ownKeys[i];
		const descriptor = Object.getOwnPropertyDescriptor(api, key);
		if (descriptor && typeof descriptor.value === 'function') {
			handlers[key] = descriptor.value;
		}
	}

	let proto = Object.getPrototypeOf(api);
	while (proto && proto !== Object.prototype) {
		const names = Object.getOwnPropertyNames(proto);
		for (let i = 0; i < names.length; i++) {
			const name = names[i];
			if (name === 'constructor' || name in handlers) {
				continue;
			}
			const descriptor = Object.getOwnPropertyDescriptor(proto, name);
			if (descriptor && typeof descriptor.value === 'function') {
				handlers[name] = descriptor.value;
			}
		}
		proto = Object.getPrototypeOf(proto);
	}

	return handlers;
};

/**
 * Exposes an API surface inside a worker.
 *
 * Registers the API for worker calls. Both sync and async handlers are supported.
 *
 * Only function properties are exposed. Non-function properties are ignored,
 * and prototype methods are included (excluding `constructor`).
 *
 * @param api - Object containing the worker methods.
 * @returns The function-only API surface.
 *
 * @example
 * ```ts
 * const api = expose({
 * 	buildBuffer: () => {
 * 		const buffer = new ArrayBuffer(1024);
 * 		return transfer(buffer, [buffer]);
 * 	}
 * });
 * ```
 *
 * @example
 * ```ts
 * const api = expose({
 * 	add: (a: number, b: number): number => a + b
 * });
 * ```
 *
 * ```js
 * const api = expose({
 * 	add: (a, b) => a + b
 * });
 * ```
 *
 * @example
 * ```ts
 * const api = expose({
 * 	encode: (input: Uint8Array): Uint8Array => {
 * 		const output = new Uint8Array(input.length);
 * 		for (let i = 0; i < input.length; i++) {
 * 			output[i] = input[i] ^ 0x5a;
 * 		}
 * 		return output;
 * 	}
 * });
 * ```
 *
 * ```js
 * const api = expose({
 * 	encode: (input) => {
 * 		const output = new Uint8Array(input.length);
 * 		for (let i = 0; i < input.length; i++) {
 * 			output[i] = input[i] ^ 0x5a;
 * 		}
 * 		return output;
 * 	}
 * });
 * ```
 */
export const expose = <T extends object>(
	api: T
): ExposedThreadApi<T> => {
	const handlers = collectHandlers(api);

	const messenger = createWorkerMessenger();
	messenger.onMessage(async (data: unknown): Promise<void> => {
		if (!isThreadRequest(data)) {
			return;
		}

		const { id, method, args } = data;
		const handler = handlers[method];
		if (!handler) {
			sendResponse(messenger, { id, ok: false, error: serializeError(`Unknown method: ${method}`) });
			return;
		}

		try {
			const result = await Reflect.apply(handler, api, args);
			if (isTransferableResult(result)) {
				sendResponse(messenger, { id, ok: true, value: result.value }, result.transfer);
				return;
			}
			sendResponse(messenger, { id, ok: true, value: result });
		} catch (error) {
			sendResponse(messenger, { id, ok: false, error: serializeError(error) });
		}
	});

	return handlers as ExposedThreadApi<T>;
};

/**
 * Marks a value to be transferred alongside a worker response.
 *
 * @param value - Response value to send back to the caller.
 * @param transfer - Transfer list used with postMessage.
 * @returns Transferable result wrapper.
 *
 * @example
 * ```ts
 * const api = expose({
 * 	buildBuffer: () => {
 * 		const buffer = new ArrayBuffer(1024);
 * 		return transfer(buffer, [buffer]);
 * 	}
 * });
 * ```
 */
export const transfer = <T>(value: T, transferList: TransferList): TransferableResult<T> => ({
	value,
	transfer: transferList
});
