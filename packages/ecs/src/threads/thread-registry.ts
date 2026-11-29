import { assert, IS_WORKER } from '@dark-star/misc';
import { createThreadPool, ThreadHandle } from '@dark-star/threads';
import { type ThreadPool } from '@dark-star/threads';

import type { EcsWorkerApi } from './ecs-thread';
import { EcsThread } from './ecs-thread';
import type { Thread } from './thread';

/**
 * Configures the optional pool running ECS worker systems.
 */
export type ThreadRegistryOptions = {
	/**
	 * Number of workers to create for a pool. Omit or use one to run without a pool.
	 */
	threadCount?: number;
};

/**
 * Owns dedicated thread handles indexed by their registered descriptors.
 */
export class DedicatedThreadRegistry implements Disposable {
	/**
	 * @private
	 *
	 * Thread descriptors and their owned handles.
	 */
	#threads: Map<Thread, ThreadHandle<any>> = new Map();
	/**
	 * @private
	 *
	 * Whether dedicated thread shutdown has been requested.
	 */
	#disposed: boolean = false;

	/**
	 * Reports the number of registered dedicated threads.
	 *
	 * @returns The number of owned dedicated handles.
	 */
	public get count(): number {
		return this.#threads.size;
	}

	/**
	 * Starts and registers a dedicated thread for the descriptor.
	 *
	 * @typeParam TApi - Remote API exposed by the thread.
	 * @param thread - Descriptor supplying the entry module and startup options.
	 * @returns The registered thread handle.
	 */
	public register<TApi extends Record<string, unknown>>(thread: Thread<TApi>): ThreadHandle<TApi> {
		assert(!this.#disposed, 'Thread registry has been disposed');

		const existing = this.#threads.get(thread);
		if (existing) {
			return existing;
		}

		const handle = new ThreadHandle<TApi>(thread.source, thread.options);
		this.#threads.set(thread, handle);
		return handle;
	}

	/**
	 * Looks up the live handle associated with a thread descriptor.
	 *
	 * @throws If the descriptor is unregistered.
	 * @typeParam TApi - Remote API exposed by the thread.
	 * @param thread - Dedicated thread descriptor being registered or resolved.
	 * @returns The owned dedicated handle.
	 */
	public get<TApi extends Record<string, unknown>>(thread: Thread<TApi>): ThreadHandle<TApi> {
		assert(!this.#disposed, 'Thread registry has been disposed');

		const existing = this.#threads.get(thread);
		if (!existing) {
			assert(false, 'Thread is not registered in this world');
		}

		return existing;
	}

	/**
	 * Disposes the owned dedicated threads and clears registration.
	 */
	public dispose(): void {
		if (this.#disposed) {
			return;
		}

		this.#disposed = true;

		for (const handle of this.#threads.values()) {
			handle.dispose();
		}
		this.#threads.clear();
	}

	/**
	 * Disposes dedicated threads through the disposable protocol.
	 */
	public [Symbol.dispose](): void {
		this.dispose();
	}
}

/**
 * Groups the ECS worker pool and dedicated threads owned by a world.
 */
export class ThreadRegistry implements Disposable {
	/**
	 * Registry of threads created from dedicated thread descriptors.
	 */
	public readonly dedicated: DedicatedThreadRegistry;
	/**
	 * Pool for scheduled ECS jobs, or null when using only the calling thread.
	 */
	public readonly ecs: ThreadPool<EcsWorkerApi> | null;

	/**
	 * @private
	 *
	 * Whether the combined thread registry has begun shutdown.
	 */
	#disposed: boolean = false;

	/**
	 * Creates the thread registry and optional ECS worker pool.
	 *
	 * @param options - Configuration of the ECS worker source and worker count.
	 */
	constructor(options: ThreadRegistryOptions = {}) {
		this.dedicated = new DedicatedThreadRegistry();

		const ecsWorkerCount = Math.max(1, Math.floor(options.threadCount ?? 1));
		this.ecs = !IS_WORKER && ecsWorkerCount > 1
			? createThreadPool(EcsThread.source, EcsThread.options, { threadCount: ecsWorkerCount, respawn: false })
			: null;
	}

	/**
	 * Reports how many workers are assigned to the ECS pool.
	 *
	 * @returns Number of ECS workers, excluding the main thread.
	 */
	public get ecsCount(): number {
		return this.ecs ? this.ecs.threads : 0;
	}

	/**
	 * Reports the number of dedicated threads registered by the world.
	 *
	 * @returns Number of registered dedicated threads.
	 */
	public get dedicatedCount(): number {
		return this.dedicated.count;
	}

	/**
	 * Reports the combined thread count for the world.
	 *
	 * @returns The calling thread plus the ECS and dedicated worker counts.
	 */
	public get count(): number {
		return 1 + this.ecsCount + this.dedicatedCount;
	}

	/**
	 * Disposes both the ECS worker pool and the dedicated thread registry.
	 */
	public dispose(): void {
		if (this.#disposed) {
			return;
		}

		this.#disposed = true;

		this.dedicated.dispose();
		if (this.ecs) {
			this.ecs.dispose();
		}
	}

	/**
	 * Disposes the registry through the disposable protocol.
	 */
	public [Symbol.dispose](): void {
		this.dispose();
	}
}

