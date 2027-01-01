import type { QueryRegistry, Registry, RegistryView } from '@dark-star/entities';

import type { EventRegistry } from '../event';
import type { Executor, ReactiveSystem, System } from '../system';
import type { Plugin } from '../plugin';
import type { ParametersOf, ValidSystemParameters } from '../system/system';
import type { MainParameter, SystemParameters } from '../system/system-parameter';
import type { ThreadRegistry } from '../threads';
import type { EntityCommandBuffer, MainCommandBuffer } from '../commands';
import type { ResourceStore } from '../resource';
import type { SystemParameterBindings } from '../system/system-parameter-bindings';

import type { WorldSync } from './world-sync';
import type { WorldRevisions } from './world-revisions';

/**
 * Services available when resolving a parameter on either the main thread or a worker.
 */
export interface WorldContext {
	/**
	 * @internal
	 *
	 * World revision sequence used by storage writes and change filters.
	 */
	readonly revisions: WorldRevisions;
	/**
	 * Registry used to resolve world-local storage or component IDs.
	 */
	readonly registry: RegistryView;
	/**
	 * Query registry matching the tables visible on the executing thread.
	 */
	readonly queries: QueryRegistry;
	/**
	 * Command buffer owned by the current main or worker context.
	 */
	readonly commands: EntityCommandBuffer;
	/**
	 * Registered event streams or descriptors for this world.
	 */
	readonly events: EventRegistry;
	/**
	 * Resource descriptors or instances registered with this world.
	 */
	readonly resources: Pick<ResourceStore, 'get'>;
	/** @internal System-owned parameter bindings for this world. */
	readonly systemBindings?: SystemParameterBindings;
}

/**
 * Runtime controls for enabling, disabling, pausing, and resuming registered systems.
 */
export interface SystemControls extends Pick<Executor, 'pause' | 'resume'> {
	/** Enables future invocations. Changes missed while disabled are never replayed. */
	enable(system: System | ReactiveSystem): void;
	/** Stops a scheduled system or suppresses delivery of matching structural changes. */
	disable(system: System | ReactiveSystem): void;
}

/**
 * Main-world control surface for registration results, simulation ticks, and disposal.
 */
export interface World extends WorldContext, AsyncDisposable {
	/**
	 * Registry used to resolve world-local storage or component IDs.
	 */
	readonly registry: Registry;
	/**
	 * ECS pool and dedicated worker handles owned by the main world.
	 */
	readonly threads: ThreadRegistry;
	/**
	 * Systems in their world registration order.
	 */
	readonly systems: SystemControls;
	/**
	 * Installed plugins in the order they were added to the builder.
	 */
	readonly plugins: readonly Plugin[];
	/**
	 * Authoritative command buffer for deferred structural changes.
	 */
	readonly commands: MainCommandBuffer;
	/**
	 * Manual commit and pending-change checks for the main world.
	 */
	readonly sync: WorldSync;
	/**
	 * Whether world work is pending or storage is unavailable for an immediate read.
	 *
	 * @remarks A UI attaching between frames can take its initial snapshot synchronously
	 *   when this is false. During a tick, wait for `onAfterTick` to read committed data.
	 *   The flag describes this instant only and cannot reserve storage across an await.
	 */
	readonly isBusy: boolean;
	/**
	 * Whether shutdown has passed any in-flight tick and reached service cleanup.
	 */
	readonly isDisposed: boolean;

	/**
	 * Runs a simulation tick and applies its deferred work at the configured sync boundaries.
	 *
	 * @remarks Calls made while a tick is in flight share that tick's promise.
	 * @param deltaSeconds - Amount of simulation time to advance in seconds. Defaults to zero.
	 * @returns A promise that settles when the tick and its final commit complete.
	 */
	tick(deltaSeconds?: number): Promise<void>;
	/**
	 * Runs one operation on the main world, at idle or after the current tick commits.
	 *
	 * @remarks Execution is exclusive through callback settlement and publication. Await
	 *   this operation from outside a tick or callback that owns the world boundary.
	 * @typeParam TDependencies - Ordered system parameter tuple for the operation.
	 * @typeParam TResult - Callback result, including an optional promise.
	 * @param dependencies - Descriptors resolved when the operation starts.
	 * @param callback - Operation receiving the resolved dependencies.
	 * @returns The result after deferred changes are applied and published.
	 */
	execute<const TDependencies extends SystemParameters, TResult>(
		dependencies: ValidSystemParameters<TDependencies>,
		callback: (...args: ParametersOf<TDependencies>) => TResult
	): Promise<Awaited<TResult>>;
	/**
	 * Subscribes to the committed state of each successful simulation tick.
	 *
	 * @remarks Listeners run synchronously on the main thread in registration order,
	 *   after the final commit and before `tick()` resolves. Calls that share a tick
	 *   produce one notification. Startup, `execute()` and failed ticks produce none.
	 *   Copy values needed after the callback returns. A listener error rejects the
	 *   tick after the remaining listeners run, without rolling back simulation work.
	 * @param callback - Synchronous reader receiving the world that finished ticking.
	 * @returns An idempotent unsubscribe function. Disposal also releases the listener.
	 */
	onAfterTick(callback: (world: World) => void): () => void;
	/**
	 * Registers application cleanup for the end of this world's lifetime.
	 *
	 * @remarks The main thread waits for accepted work and `Dispose` systems, then
	 *   awaits each callback in registration order before releasing world services.
	 *   Register a `Dispose` system on the builder for cleanup that needs injected
	 *   system parameters. New ticks and one-off operations are closed during shutdown.
	 * @param callback - Synchronous or asynchronous cleanup receiving the closing world.
	 * @returns An idempotent function that cancels cleanup before it starts.
	 */
	onDispose(callback: (world: World) => void | Promise<void>): () => void;
	/**
	 * Stops the world and releases its threads, resource instances, and storage.
	 *
	 * @returns A promise that settles when shutdown has completed.
	 */
	dispose(): Promise<void>;
}

/**
 * System parameter that injects the main world and declares access to its services.
 */
export const World: MainParameter<World> = Object.freeze({
	/**
	 * Keeps systems that request the main world on the calling thread.
	 */
	mainThreadOnly: true,
	/**
	 * Reports a scheduling conflict with every parameter it is compared against.
	 *
	 * @param _other - Other parameter considered by the scheduler.
	 * @returns True because the world exposes broad access to its services.
	 */
	conflictsWith(_other: unknown): boolean {
		return true;
	},
	/**
	 * Supplies the main world to the current system callback.
	 *
	 * @param world - Main world executing the system.
	 * @returns The provided main world.
	 */
	resolve(world: World): World {
		return world;
	}
});
