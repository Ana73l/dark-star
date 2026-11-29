import { ThreadApi, ThreadHandle, ThreadOptions, ThreadSource } from '@dark-star/threads';

import type { World } from '../world/world';
import type { MainParameter } from '../system/system-parameter';

/**
 * Descriptor for a dedicated thread and the system parameter resolving its handle.
 *
 * @typeParam TApi - Remote API exposed by the thread.
 */
export class Thread<TApi extends Record<string, unknown> = ThreadApi> implements MainParameter<ThreadHandle<TApi>> {
    /**
     * Origin of the data, descriptor, or storage being copied.
     */
    public readonly source: ThreadSource;
    /**
     * Configuration for this operation and its optional behavior.
     */
    public readonly options: ThreadOptions;

    /**
     * Records the source and startup options for a dedicated thread.
     *
     * @param source - Entry module or worker source used to start the thread.
     * @param options - Worker startup options.
     */
    constructor(source: ThreadSource, options: ThreadOptions = {}) {
        this.source = source;
        this.options = options;
    }

    /**
     * Limits resolution of a dedicated thread handle to the main world.
     */
    public readonly mainThreadOnly: true = true as const;

    /**
     * Reports whether this thread parameter conflicts with another declared parameter.
     *
     * @param other - Other declaration or value being compared.
     * @returns False because the descriptor does not declare ECS data access.
     */
    public conflictsWith(other: unknown): boolean {
        return other === this || (other as { target?: unknown })?.target === this;
    }

	/**
	 * Looks up the dedicated thread for the main world.
	 *
	 * @throws If the thread is unregistered.
	 * @param world - World whose registry and services resolve this operation.
	 * @returns The registered handle exposing the remote API.
	 */
	public resolve(world: World): ThreadHandle<TApi> {
		return world.threads.dedicated.get(this);
	}
}

/**
 * Defines a dedicated thread that can be registered with the world builder.
 *
 * @typeParam TApi - Remote API exposed by the thread.
 * @param source - Entry module or worker source.
 * @param options - Optional startup settings.
 * @returns The descriptor used for registration and injection.
 */
export const thread = <TApi extends Record<string, unknown>>(
    source: ThreadSource,
    options: ThreadOptions = {}
): Thread<TApi> => new Thread<TApi>(source, options);
