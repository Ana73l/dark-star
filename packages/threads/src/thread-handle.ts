import { assert } from '@dark-star/misc';
import type { Promisify } from '@dark-star/misc';
import { createWorker } from '@dark-star/web-worker';
import type {
    WorkerOptions as ThreadOptions,
    WorkerSource as ThreadSource,
    TransferList,
    WorkerHandle
} from '@dark-star/web-worker';

import { deserializeError, isThreadResponse } from './message';
import type { ThreadRequest } from './message';
import { createApiProxy } from './api-proxy';
import type { ExposedThreadApi } from './expose';

/**
 * Shape of a worker API exposed via `expose`.
 */
export type ThreadApi = Record<string, (...args: any[]) => unknown>;
/**
 * Proxy surface for a worker API.
 */
export type ThreadApiProxy<T extends Record<string, unknown>> = Promisify<ExposedThreadApi<T>>;

type PendingRequest = {
    resolve: (value: unknown) => void;
    reject: (reason: unknown) => void;
};

/**
 * Represents a single worker and its callable API.
 *
 * Sends method calls to a worker and resolves them when responses arrive.
 * Pending calls are rejected when the worker terminates or errors.
 */
export class ThreadHandle<TApi extends Record<string, unknown> = ThreadApi> implements Disposable {
    public readonly source: ThreadSource;
    public readonly options: ThreadOptions;

    #worker: WorkerHandle;
    #pending: Map<number, PendingRequest> = new Map();
    #nextRequestId: number = 1;
    #terminated: boolean = false;
    #api: ThreadApiProxy<TApi>;
    #errorHandlers: Array<(error: unknown) => void> = [];

    constructor(source: ThreadSource, options: ThreadOptions = {}) {
        this.source = source;
        this.options = options;
        this.#api = createApiProxy((method, args) => this.call(method, args));
        this.#worker = createWorker(this.source, this.options);
        this.#worker.onMessage((data) => this.#handleMessage(data));
        this.#worker.onError((error) => this.#handleError(error));
		this.#worker.onExit?.((code) => this.#handleError(new Error(`Worker exited with code ${code}`)));
    }

    /**
     * Proxy for calling worker methods by name.
     */
    public get api(): ThreadApiProxy<TApi> {
        return this.#api;
    }

    /**
     * Sends a method call to the worker.
     *
     * @param method - Method name to invoke.
     * @param args - Arguments for the call.
     * @param transfer - Optional transfer list.
     * @returns Promise resolved with the handler return value.
     *
     * @example
     * ```ts
     * const value = await thread.call('add', [1, 2]);
     * ```
     */
    public call(method: string, args: unknown[] = [], transfer?: TransferList): Promise<unknown> {
        assert(!this.#terminated, 'Thread has been terminated');

        const id = this.#nextRequestId++;
        const request: ThreadRequest = { id, method, args };

        return new Promise<unknown>((resolve, reject) => {
            this.#pending.set(id, { resolve, reject });

            try {
                this.#worker.postMessage(request, transfer);
            } catch (error) {
                this.#pending.delete(id);
                reject(error);
            }
        });
    }

    /**
     * Registers a handler invoked when the worker emits an error.
     *
     * Handlers are called after pending calls are rejected.
     *
     * @param handler - Error handler callback.
     */
    public onError(handler: (error: unknown) => void): void {
        this.#errorHandlers.push(handler);
    }

    /**
     * Terminates the worker and rejects all pending calls.
     */
    public terminate(): void {
        if (this.#terminated) {
            return;
        }

        this.#terminated = true;

        for (const pending of this.#pending.values()) {
            pending.reject(new Error('Thread terminated'));
        }
        this.#pending.clear();

        this.#worker.terminate();
        this.#errorHandlers.length = 0;
    }

    /**
     * Disposes the thread handle.
     *
     * This is equivalent to {@link terminate}.
     */
    public dispose(): void {
        this.terminate();
    }

    public [Symbol.dispose](): void {
        this.dispose();
    }

    #handleMessage(data: unknown): void {
        const responseId = this.#extractResponseId(data);
        if (responseId === null) {
            return;
        }

        const pending = this.#pending.get(responseId);
        if (!pending) {
            return;
        }

        try {
            if (!isThreadResponse(data)) {
                this.#pending.delete(responseId);
                pending.reject(new Error('Malformed thread response'));
                return;
            }

            this.#pending.delete(responseId);

            if (data.ok) {
                pending.resolve(data.value);
            } else {
                pending.reject(deserializeError(data.error));
            }
        } catch (error) {
            this.#pending.delete(responseId);
            pending.reject(error);
        }
    }

    #handleError(error: unknown): void {
        if (this.#terminated) {
            return;
        }

        this.#terminated = true;

        for (const pending of this.#pending.values()) {
            pending.reject(error);
        }
        this.#pending.clear();

        for (let i = 0; i < this.#errorHandlers.length; i++) {
            try {
                this.#errorHandlers[i](error);
            } catch {
                // Ignore errors in error handlers.
            }
        }

        this.#errorHandlers.length = 0;
		this.#worker.terminate();
    }

    #extractResponseId(data: unknown): number | null {
        if (!data || typeof data !== 'object') {
            return null;
        }

        const candidate = data as { id?: unknown };
        return typeof candidate.id === 'number' ? candidate.id : null;
    }
}
