import { assert } from '@dark-star/misc';
import type { TransferList, WorkerOptions as ThreadOptions, WorkerSource as ThreadSource } from '@dark-star/web-worker';

import type { ThreadApiProxy } from './thread-handle';
import { ThreadHandle } from './thread-handle';
import { createApiProxy } from './api-proxy';

/**
 * Pool configuration options.
 */
export type ThreadPoolOptions = {
    /**
     * Number of worker threads in the pool.
     */
    threadCount?: number;
    /**
     * Respawn workers when they fail. When disabled, a worker failure terminates the pool.
     */
    respawn?: boolean;
};

type QueuedCall = {
    method: string;
    args: unknown[];
    transfer?: TransferList;
    resolve: (value: unknown) => void;
    reject: (reason: unknown) => void;
};

/**
 * Pool of worker threads with a simple FIFO queue.
 *
 * Each thread processes one request at a time. Additional requests are queued
 * and dispatched as threads become available.
 */
export class ThreadPool<TApi extends Record<string, unknown>> implements Disposable {
    #handles: ThreadHandle<TApi>[];
    #busy: Uint8Array;
    #busyCount: number = 0;
    #idleWaiters: Array<() => void> = [];
    #queue: QueuedCall[] = [];
    #queueHead: number = 0;
    #nextIndex: number = 0;
    #terminated: boolean = false;
    #barrierActive: boolean = false;
    #api: ThreadApiProxy<TApi>;
    #source: ThreadSource;
    #options: ThreadOptions;
    #respawn: boolean;

    constructor(source: ThreadSource, options: ThreadOptions = {}, poolOptions: ThreadPoolOptions = {}) {
        const threadCount = poolOptions.threadCount ?? 1;
        assert(threadCount > 0, 'Thread pool threadCount must be greater than zero');

        this.#source = source;
        this.#options = options;
        this.#respawn = poolOptions.respawn ?? true;

        this.#handles = new Array(threadCount);
        for (let i = 0; i < threadCount; i++) {
            this.#handles[i] = this.#createHandle(i);
        }
        this.#busy = new Uint8Array(threadCount);
        this.#api = createApiProxy((method, args) => this.call(method, args));
    }

    public get api(): ThreadApiProxy<TApi> {
        return this.#api;
    }

	/** Whether the pool has stopped accepting calls. */
	public get isTerminated(): boolean {
		return this.#terminated;
	}

    /**
     * Total number of threads in the pool.
     */
    public get threads(): number {
        return this.#handles.length;
    }

    /**
     * Number of threads currently executing work.
     */
    public get busy(): number {
        return this.#busyCount;
    }

    /**
     * Number of idle threads.
     */
    public get free(): number {
        return this.#handles.length - this.#busyCount;
    }

    /**
     * Number of queued calls awaiting an idle thread.
     */
    public get queueLength(): number {
        return this.#queue.length - this.#queueHead;
    }

    /**
     * True when all threads are idle and the queue is empty.
     */
    public isIdle(): boolean {
        return !this.#barrierActive && this.#busyCount === 0 && this.#queue.length === this.#queueHead;
    }

    /**
     * True when any thread is busy or the queue is non-empty.
     */
    public isBusy(): boolean {
        return !this.isIdle();
    }

    /**
     * Resolves once all queued work has completed.
     *
     * The promise resolves when the queue is empty and all threads are idle.
     */
    public async waitForIdle(): Promise<void> {
        if (this.isIdle()) {
            return;
        }

        return new Promise((resolve) => this.#idleWaiters.push(resolve));
    }

    /**
     * Enqueues a call or dispatches it immediately if a thread is available.
     *
     * Calls are executed in FIFO order when all threads are busy.
     *
     * @param method - Method name to invoke.
     * @param args - Arguments for the call.
     * @param transfer - Optional transfer list.
     */
    public call(method: string, args: unknown[] = [], transfer?: TransferList): Promise<unknown> {
        assert(!this.#terminated, 'Thread pool has been terminated');

        return new Promise<unknown>((resolve, reject) => {
            const queued: QueuedCall = { method, args, transfer, resolve, reject };
            if (this.#barrierActive) {
                this.#queue.push(queued);
                return;
            }
            const index = this.#findAvailableHandle();
            if (index < 0) {
                this.#queue.push(queued);
                return;
            }

            this.#dispatch(index, queued);
        });
    }

    /**
     * Dispatches a method call to all workers.
     *
     * The pool waits until it is idle before dispatching, then blocks the queue
     * until all calls complete. Results are returned in thread order.
     *
     * @param method - Method name to invoke on each worker.
     * @param args - Shared arguments or a function that returns arguments for a worker index.
     * @param transferLists - Per-thread transfer lists.
     *
     * @example
     * ```ts
     * const results = await pool.all('flush');
     * ```
     */
    public async all(
        method: string,
        args: unknown[] | ((workerIndex: number) => unknown[]) = [],
        transferLists?: ReadonlyArray<TransferList | undefined>
    ): Promise<unknown[]> {
        assert(!this.#terminated, 'Thread pool has been terminated');

        while (!this.isIdle()) {
            await this.waitForIdle();
            assert(!this.#terminated, 'Thread pool has been terminated');
        }

        this.#barrierActive = true;
        const results = new Array(this.#handles.length);

        for (let i = 0; i < this.#handles.length; i++) {
            const transfer = transferLists ? transferLists[i] : undefined;
            this.#busy[i] = 1;
            this.#busyCount++;
            try {
				const callArgs = typeof args === 'function' ? args(i) : args;
				results[i] = this.#handles[i].call(method, callArgs, transfer).finally(() => this.#release(i));
            } catch (error) {
                this.#release(i);
                results[i] = Promise.reject(error);
            }
        }

		try {
			return await Promise.all(results);
		} catch (error) {
			await Promise.allSettled(results);
			throw error;
		} finally {
			this.#barrierActive = false;
			this.#drainQueue();
			this.#notifyIdleWaiters();
		}
    }

    /**
     * Terminates all workers in the pool.
     *
     * Pending calls are rejected, and queued calls are discarded.
     */
    public terminate(): void {
        if (this.#terminated) {
            return;
        }

        this.#terminated = true;
        this.#barrierActive = false;

        for (let i = 0; i < this.#handles.length; i++) {
            this.#handles[i].terminate();
        }

        this.#busy.fill(0);
        this.#busyCount = 0;

        for (let i = this.#queueHead; i < this.#queue.length; i++) {
            const queued = this.#queue[i];
            if (queued) {
                queued.reject(new Error('Thread pool terminated'));
            }
        }

        this.#queue.length = 0;
        this.#queueHead = 0;
        this.#notifyIdleWaiters();
    }

    #createHandle(index: number): ThreadHandle<TApi> {
        const handle = new ThreadHandle<TApi>(this.#source, this.#options);
        handle.onError((error) => this.#handleWorkerError(index, handle, error));
        return handle;
    }

    #handleWorkerError(index: number, handle: ThreadHandle<TApi>, _error: unknown): void {
		if (this.#terminated || this.#handles[index] !== handle) {
			return;
		}

		if (!this.#respawn) {
			this.terminate();
			return;
		}

		this.#handles[index] = this.#createHandle(index);
    }

    /**
     * Disposes the thread pool.
     *
     * This is equivalent to {@link terminate}.
     */
    public dispose(): void {
        this.terminate();
    }

    public [Symbol.dispose](): void {
        this.dispose();
    }

    #dispatch(index: number, queued: QueuedCall): void {
        if (this.#busy[index] === 0) {
            this.#busy[index] = 1;
            this.#busyCount++;
        }
        let callPromise: Promise<unknown>;
        try {
            callPromise = this.#handles[index].call(queued.method, queued.args, queued.transfer);
        } catch (error) {
            this.#release(index);
            queued.reject(error);
            return;
        }

        callPromise
            .then((value) => queued.resolve(value))
            .catch((error) => queued.reject(error))
            .finally(() => this.#release(index));
    }

    #release(index: number): void {
        if (this.#busy[index] !== 0) {
            this.#busy[index] = 0;
            this.#busyCount--;
        }

        this.#drainQueue();
        this.#notifyIdleWaiters();
    }

    #drainQueue(): void {
        if (this.#barrierActive) {
            return;
        }

        while (this.#queueHead < this.#queue.length) {
            const index = this.#findAvailableHandle();
            if (index < 0) {
                return;
            }

            const queued = this.#queue[this.#queueHead];
            this.#queue[this.#queueHead] = undefined as unknown as QueuedCall;
            this.#queueHead++;
            this.#dispatch(index, queued);
        }

        if (this.#queueHead === this.#queue.length) {
            this.#queue.length = 0;
            this.#queueHead = 0;
        }
    }

    #notifyIdleWaiters(): void {
        if (!this.isIdle() || this.#idleWaiters.length === 0) {
            return;
        }

        for (let i = 0; i < this.#idleWaiters.length; i++) {
            this.#idleWaiters[i]();
        }

        this.#idleWaiters.length = 0;
    }

    #findAvailableHandle(): number {
        const count = this.#handles.length;
        for (let i = 0; i < count; i++) {
            const index = (this.#nextIndex + i) % count;
            if (this.#busy[index] === 0) {
                this.#nextIndex = (index + 1) % count;
                return index;
            }
        }

        return -1;
    }
}

/**
 * Creates a thread pool instance.
 *
 * @param source - Worker source URL or identifier.
 * @param options - Worker construction options.
 * @param poolOptions - Pool sizing options.
 */
export const createThreadPool = <TApi extends Record<string, unknown>>(
    source: ThreadSource,
    options: ThreadOptions = {},
    poolOptions: ThreadPoolOptions = {}
): ThreadPool<TApi> => new ThreadPool<TApi>(source, options, poolOptions);
