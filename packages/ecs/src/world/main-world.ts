import { assert, IS_BROWSER, IS_WORKER } from '@dark-star/misc';
import { Entity, Registry, EcsSingleton } from '@dark-star/entities';
import type { Component, ComponentId, ComponentWriteData, QueryRegistry, SingletonComponent } from '@dark-star/entities';

import type { EventDescriptor } from '../event';
import { EventRegistry } from '../event';
import type { Plugin } from '../plugin';
import type { ResourceDescriptor } from '../resource';
import { ResourceStore } from '../resource/resource-store';
import type { ResourceFactoryOverride } from '../resource/resource-store';
import type { Thread } from '../threads';
import { ThreadRegistry } from '../threads';
import type { Executor, ExecutorClass, Phase, System } from '../system';
import { ReactiveSystem } from '../system/reactive-system';
import type { ParametersOf, ValidSystemParameters } from '../system/system';
import type { SystemParameters } from '../system/system-parameter';
import { SystemParameterBindings } from '../system/system-parameter-bindings';
import { PooledExecutor } from '../system/executors/pooled-executor';
import { LocalExecutor } from '../system/executors/local-executor';
import { ReactiveExecutor } from '../system/executors/reactive-executor';
import type { WorkerInitPayload, WorkerOutput } from '../worker/protocol/payloads';
import { MainCommandBuffer } from '../commands/command-buffer';

import type { WorldSync } from './world-sync';
import { PooledWorldSync, LocalWorldSync } from './world-sync';
import { WorldRevisions } from './world-revisions';
import { bindWorldCallback, lifecycleHooks } from './world-callback';
import type { WorldHook } from './world-callback';
import { Time } from './time.singleton';

import type { SystemControls, World, WorldContext } from './world';

/**
 * @internal
 *
 * A registration stays in the current iteration after cancellation, with its
 * callback cleared. This keeps removal independent of the listener's identity.
 */
type AfterTickHook = { callback?: (world: World) => void };

/**
 * @internal
 *
 * Collected registrations and runtime options used to construct a world.
 */
export type WorldOptions<TWorld extends WorldContext = World> = {
	/**
	 * ECS workers requested when greater than one. One selects main-thread execution.
	 */
	threadCount?: number;
	/**
	 * Worker entry module used for the shared bootstrap when available.
	 */
	bootstrapPath?: string;
	/**
	 * Optional executor constructor overriding the world's default.
	 */
	executor?: ExecutorClass;
	/**
	 * Component descriptors in the order used by this operation.
	 */
	components?: Component[];
	/**
	 * Initial singleton field values keyed by their descriptors.
	 */
	singletons?: ReadonlyMap<SingletonComponent<any>, ComponentWriteData<SingletonComponent<any>>>;
	/**
	 * Systems in their world registration order.
	 */
	systems?: System[];
	/** Main-thread systems invoked on matching component transitions. */
	reactiveSystems?: ReactiveSystem[];
	/**
	 * Plugin descriptors in the order they were added to the builder.
	 */
	plugins?: readonly Plugin<TWorld>[];
	/**
	 * Resource descriptors or instances registered with this world.
	 */
	resources?: ResourceDescriptor[];
	/**
	 * Creation callbacks configured for individual resource descriptors.
	 */
	resourceFactories?: ReadonlyMap<ResourceDescriptor, ResourceFactoryOverride>;
	/**
	 * Registered event streams or descriptors for this world.
	 */
	events?: EventDescriptor[];
	/**
	 * Dedicated worker descriptors to create with the world.
	 */
	threads?: Thread[];
	/** World-local phase assignments. Systems without an entry use Tick. */
	phases?: ReadonlyMap<System, Phase>;
	/** One-shot systems to run before the initial worker snapshot. */
	startup?: System[];
	/** One-shot systems to run before releasing resources. */
	dispose?: System[];
};

/**
 * @internal
 *
 * Owns main-thread storage, resources, and ECS worker execution.
 */
export class MainWorld implements World {
	/**
	 * Builds the main world, initializes services, and starts configured workers.
	 *
	 * @param options - Builder snapshot containing descriptors, thread count, and executor
	 *   configuration.
	 * @returns A promise for the initialized main world.
	 */
	public static async create(options: WorldOptions = {}): Promise<World> {
		const {
			threadCount = 1,
			bootstrapPath,
			executor,
			components = [],
			singletons,
			systems = [],
			reactiveSystems,
			plugins = [],
			resources = [],
			resourceFactories,
			events = [],
			threads = [],
			phases,
			startup = [],
			dispose = []
		} = options;

		const requestedThreads = Math.floor(threadCount);
		const useSharedBuffer =
			!IS_WORKER &&
			requestedThreads > 1 &&
			typeof SharedArrayBuffer === 'function' &&
			(!IS_BROWSER || (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true);

		if (useSharedBuffer) {
			assert(bootstrapPath, 'Worker bootstrap path is required for multithreaded execution');
		}

		const world = MainWorld.#instantiate();
		world.#plugins = Object.freeze([...plugins]);
		world.#registry = new Registry({ useSharedBuffer, trackChanges: true });
		world.#revisions = WorldRevisions.allocate(world.#registry, systems.length, useSharedBuffer);
		const sharedEventCounts = useSharedBuffer && events.length > 0
			? EventRegistry.allocateSharedCounts(events.length, requestedThreads + 1)
			: undefined;
		world.#events = new EventRegistry({ useSharedBuffer, sharedCounts: sharedEventCounts });
		world.#resources = new ResourceStore(resources, resourceFactories);
		world.#threads = new ThreadRegistry({ threadCount: useSharedBuffer ? requestedThreads : 1 });
		world.#commands = new MainCommandBuffer(world.#registry);
		const pool = world.#threads.ecs;
		const pooledSync = pool ? new PooledWorldSync(world, world.#resources) : null;
		world.#sync = pooledSync ?? new LocalWorldSync(world, world.#resources);

		try {
			const systemBindings = SystemParameterBindings.allocate(systems, useSharedBuffer);
			world.#systemBindings = systemBindings;
			MainWorld.#registerComponents(world, components);
			world.#timeId = world.#registry.resolveComponentId(Time);
			if (singletons) {
				for (const [component, value] of singletons) {
					world.#registry.attachComponent(world.#registry.resolveComponentId(component), component, value);
				}
			}

			MainWorld.#registerEvents(world, events);
			MainWorld.#registerThreads(world, threads);
			await world.#resources.initialize(world);

			if (reactiveSystems?.length) {
				const reactive = new ReactiveExecutor(world.#registry, reactiveSystems);
				world.#reactive = reactive;
				reactive.bind(world, reactiveSystems);
				world.#commands.setReactiveExecutor(reactive);
			}

			if (dispose.length > 0) {
				const hooks = world.#disposeHooks ??= new Set();
				for (const hook of lifecycleHooks(dispose, phases)) {
					hooks.add(hook);
				}
			}

			if (startup.length > 0) {
				const hooks = lifecycleHooks(startup, phases);
				world.#commands.apply();
				for (const callback of hooks) {
					await callback(world);
					world.#commands.apply();
				}
			}

			const ExecutorClass = executor ?? (pool ? PooledExecutor : LocalExecutor);
			const systemExecutor = new ExecutorClass(world, systems, phases);
			world.#executor = systemExecutor;

			if (pool && pooledSync) {
				const componentIds = [Entity, EcsSingleton, ...components].map((component) =>
					world.#registry.getComponentId(component)
				);
				world.#commands.apply();

				const resourceChanges = world.#resources.drainChanges();
				const eventChanges = world.#events.publishChanges();
				// Worker initialization attaches event pages before resolving resources.
				world.#events.publishSharedCounts(eventChanges);

				const payload: Omit<WorkerInitPayload, 'eventProducer'> = {
					bootstrapPath: bootstrapPath!,
					componentIds,
					revisionBuffer: world.#revisions.buffer,
					...(systemBindings.buffer ? { systemStateBuffer: systemBindings.buffer } : {}),
					systemCount: systems.length,
					eventCount: events.length,
					sharedEventCounts,
					resourceCount: world.#resources.count,
					sync: pooledSync.takePayload(resourceChanges, eventChanges)
				};
				const outputs = await pool.all('init', (index) => [{ ...payload, eventProducer: index + 1 }]);
				for (const output of outputs) {
					pooledSync.queueWorkerOutput(output as WorkerOutput | undefined);
				}
				if (pooledSync.hasPendingChanges()) {
					await pooledSync.commit(pooledSync.hasPendingWorkerCommands);
				}
			}

			world.#ready = true;
		} catch (error) {
			try {
				await world.dispose();
			} catch (disposeError) {
				throw new AggregateError([error, disposeError], 'World initialization and disposal failed');
			}

			throw error;
		}

		return world;
	}

	/**
	 * @private
	 *
	 * Registry used to resolve world-local storage or component IDs.
	 */
	#registry!: Registry;
	#timeId!: ComponentId;
	readonly #time = { deltaSeconds: 0, elapsedSeconds: 0, tick: 0 };

	/**
	 * @private
	 *
	 * The authoritative sequence for page change tracking.
	 */
	#revisions!: WorldRevisions;
	/**
	 * @private
	 *
	 * Registered event streams or descriptors for this world.
	 */
	#events!: EventRegistry;
	/**
	 * @private
	 *
	 * Resource descriptors or instances registered with this world.
	 */
	#resources!: ResourceStore;
	/**
	 * @private
	 *
	 * Owned ECS pool and dedicated thread handles.
	 */
	#threads!: ThreadRegistry;
	/**
	 * @private
	 *
	 * Executor bound to this world's registered systems.
	 */
	#executor!: Executor;
	/** @private Main-only system bindings and pending structural changes. */
	#reactive?: ReactiveExecutor;
	/** System-specific state and local instances owned by this world. */
	#systemBindings?: SystemParameterBindings;
	/**
	 * @private
	 *
	 * Reactive controls are available during startup. Scheduled systems bind
	 * after startup, and ticking waits for worker initialization as well.
	 */
	readonly #systems: SystemControls = {
		enable: (system) => this.#setEnabled(system, true),
		disable: (system) => this.#setEnabled(system, false),
		pause: (system) => {
			assert(this.#executor, 'Scheduled systems are unavailable during startup');
			this.#executor.pause(system);
		},
		resume: (system) => {
			assert(this.#executor, 'Scheduled systems are unavailable during startup');
			this.#executor.resume(system);
		}
	};
	/** @private Set once startup, executor construction and worker synchronization have completed. */
	#ready = false;
	/**
	 * @private
	 *
	 * Installed plugins exposed to inspection tools.
	 */
	#plugins!: readonly Plugin[];
	/**
	 * @private
	 *
	 * Main-thread buffer holding deferred structural edits.
	 */
	#commands!: MainCommandBuffer;
	/**
	 * @private
	 *
	 * Synchronizer applying commits and reporting changes to workers.
	 */
	#sync!: LocalWorldSync | PooledWorldSync;

	/**
	 * @private
	 *
	 * Whether shutdown has passed the active tick and entered service cleanup.
	 */
	#isDisposed: boolean = false;
	/**
	 * @private
	 *
	 * Shared promise for the tick currently running, if any.
	 */
	#activeTick?: Promise<void>;
	/**
	 * @private
	 *
	 * Completion of the last accepted one-off operation, after earlier work settles.
	 */
	#pendingExecution?: Promise<void>;
	/**
	 * @private
	 *
	 * Listeners allocated on demand and read directly on the successful tick path.
	 */
	#afterTickHooks?: AfterTickHook[];
	/**
	 * @private
	 *
	 * Dispose systems followed by callbacks registered on the running world.
	 */
	#disposeHooks?: Set<WorldHook>;
	/**
	 * @private
	 *
	 * Whether a previous tick failed and the world can no longer advance.
	 */
	#tickFailed = false;
	/**
	 * @private
	 *
	 * Shared completion promise for world shutdown.
	 */
	#disposal?: Promise<void>;

	/**
	 * @private
	 *
	 * Publishes the final commit while concurrent callers still share this tick.
	 * Capturing the length defers new subscriptions until the next tick.
	 */
	readonly #finishTick = (): void => {
		const hooks = this.#afterTickHooks;
		let errors: unknown[] | undefined;
		if (hooks) {
			const count = hooks.length;
			for (let i = 0; i < count; i++) {
				const callback = hooks[i].callback;
				try {
					callback?.(this);
				} catch (error) {
					(errors ??= []).push(error);
				}
			}
		}

		this.#activeTick = undefined;
		if (errors) {
			throw errors.length === 1 ? errors[0] : new AggregateError(errors, 'After-tick callbacks failed');
		}
	};

	/**
	 * @private
	 *
	 * Records a failed tick and stops further synchronization.
	 *
	 * @param error - Failure reported by system execution or commit.
	 */
	readonly #failTick = (error: unknown): never => {
		this.#tickFailed = true;
		this.#sync.abort();
		this.#activeTick = undefined;
		throw error;
	};

	/**
	 * @internal
	 * Restricts allocation to the factory that initializes every world service.
	 *
	 * @param factory - Private factory identity supplied during allocation.
	 */
	constructor(factory: never) {
		assert(factory === MainWorld.#instantiate, 'Create worlds through the world builder');
	}

	/**
	 * @internal
	 *
	 * Supplies the authoritative revision sequence to the executor and synchronization.
	 */
	public get revisions(): WorldRevisions {
		return this.#revisions;
	}

	/** @internal Bindings supplied to the system executor. */
	public get systemBindings(): SystemParameterBindings | undefined {
		return this.#systemBindings;
	}

	/**
	 * Exposes the authoritative entity registry.
	 *
	 * @returns Registry that owns structural mutation.
	 */
	public get registry(): Registry {
		assert(!this.#isDisposed, 'World has been disposed');

		return this.#registry;
	}

	/**
	 * Exposes live table matching for the world.
	 *
	 * @returns Query registry bound to the authoritative storage.
	 */
	public get queries(): QueryRegistry {
		assert(!this.#isDisposed, 'World has been disposed');

		return this.#registry.queries;
	}

	/**
	 * Exposes the main world's registered event streams.
	 *
	 * @returns The registry that participates in event publication.
	 */
	public get events(): EventRegistry {
		assert(!this.#isDisposed, 'World has been disposed');

		return this.#events;
	}

	/**
	 * Exposes the threads available to main-world systems.
	 *
	 * @returns The world's pool and dedicated thread registry.
	 */
	public get threads(): ThreadRegistry {
		assert(!this.#isDisposed, 'World has been disposed');

		return this.#threads;
	}

	/**
	 * Exposes runtime controls for the world's registered systems.
	 *
	 * @returns Controls for enabling, disabling, pausing, and resuming systems.
	 */
	public get systems(): SystemControls {
		assert(!this.#isDisposed, 'World has been disposed');

		return this.#systems;
	}

	/**
	 * Returns the installed plugin descriptors for inspection.
	 */
	public get plugins(): readonly Plugin[] {
		return this.#plugins;
	}

	/**
	 * Exposes the main-thread command buffer.
	 *
	 * @returns The stream used to record deferred structural changes.
	 */
	public get commands(): MainCommandBuffer {
		assert(!this.#isDisposed, 'World has been disposed');

		return this.#commands;
	}

	/**
	 * Exposes commit and change detection for the world.
	 *
	 * @returns The synchronizer for local commands and worker publication.
	 */
	public get sync(): WorldSync {
		assert(!this.#isDisposed, 'World has been disposed');

		return this.#sync;
	}

	/**
	 * Reports whether the world has entered service cleanup.
	 *
	 * @returns True once the world has reached its disposal phase.
	 */
	public get isDisposed(): boolean {
		return this.#isDisposed;
	}

	/**
	 * Checks whether a new synchronous reader must wait for a committed snapshot.
	 *
	 * @returns True during setup, queued work, worker publication, failure or shutdown.
	 */
	public get isBusy(): boolean {
		return !this.#ready || this.#tickFailed || !!this.#disposal || !!this.#activeTick ||
			!!this.#pendingExecution || (this.#sync instanceof PooledWorldSync && !!this.#sync.pendingCommit);
	}

	/**
	 * Exposes world-local resource lookup.
	 *
	 * @returns The resource store's lookup interface.
	 */
	public get resources(): WorldContext['resources'] {
		assert(!this.#isDisposed, 'World has been disposed');

		return this.#resources;
	}

	/**
	 * Runs a tick or returns the promise for the current in-flight tick.
	 *
	 * @param deltaSeconds - Amount of simulation time to advance in seconds.
	 * @returns A promise for completion of the tick and its deferred work.
	 */
	public tick(deltaSeconds = 0): Promise<void> {
		if (this.#activeTick) {
			return this.#activeTick;
		}
		if (this.#disposal) {
			return Promise.reject(new Error('World is shutting down'));
		}
		if (this.#tickFailed) {
			return Promise.reject(new Error('The world tick failed'));
		}
		if (!this.#ready) {
			return Promise.reject(new Error('World is not ready'));
		}

		// Store the promise before systems can call back into the world.
		const ready = this.#pendingExecution?.then(() => assert(!this.#tickFailed, 'The world tick failed'));
		this.#activeTick = (ready ?? Promise.resolve())
			.then(() => {
				this.#time.deltaSeconds = deltaSeconds;
				this.#time.elapsedSeconds += deltaSeconds;
				this.#time.tick++;
				this.#registry.setComponent(this.#timeId, this.#timeId, this.#time);
				return this.#executor.run(deltaSeconds);
			})
			.then(this.#finishTick, this.#failTick);
		return this.#activeTick;
	}

	/**
	 * Queues a one-off operation behind accepted ticks and callbacks.
	 *
	 * @typeParam TDependencies - Ordered system parameter tuple for the operation.
	 * @typeParam TResult - Value or promise returned by the callback.
	 * @param dependencies - Descriptors resolved when the operation starts.
	 * @param callback - Operation receiving the resolved dependencies.
	 * @returns The settled result after synchronization.
	 */
	public async execute<const TDependencies extends SystemParameters, TResult>(
		dependencies: ValidSystemParameters<TDependencies>,
		callback: (...args: ParametersOf<TDependencies>) => TResult
	): Promise<Awaited<TResult>> {
		assert(!this.#disposal, 'World is shutting down');
		assert(!this.#tickFailed, 'The world tick failed');
		assert(this.#ready, 'World is not ready');

		const tick = this.#activeTick;
		const invoke = bindWorldCallback<TDependencies, TResult>(dependencies, callback);
		const execution = (this.#pendingExecution ?? Promise.resolve())
			.then(() => tick)
			.then(() => this.#runExecution(invoke));
		const finish = (): void => {
			if (this.#pendingExecution === settled) {
				this.#pendingExecution = undefined;
			}
		};
		const settled = execution.then(finish, finish);
		this.#pendingExecution = settled;

		return execution;
	}

	/**
	 * Reads the committed world after every successful tick on the main thread.
	 *
	 * @param callback - Synchronous listener called before the tick promise resolves.
	 * @returns A function that removes this registration, including during publication.
	 */
	public onAfterTick(callback: (world: World) => void): () => void {
		assert(!this.#disposal, 'World is shutting down');
		assert(typeof callback === 'function', 'onAfterTick expects a callback');

		const hook: AfterTickHook = { callback };
		(this.#afterTickHooks ??= []).push(hook);

		return () => {
			const hooks = this.#afterTickHooks;
			if (hook.callback && hooks) {
				// Keep any in-flight iteration stable and skip the listener immediately.
				hook.callback = undefined;
				this.#afterTickHooks = hooks.length === 1 ? undefined : hooks.filter(entry => entry !== hook);
			}
		};
	}

	/**
	 * Runs application cleanup after the Dispose phase and before service release.
	 *
	 * @param callback - Cleanup that can read the world and return a promise.
	 * @returns A function that removes this registration before it starts.
	 */
	public onDispose(callback: (world: World) => void | Promise<void>): () => void {
		assert(!this.#disposal, 'World is shutting down');
		assert(typeof callback === 'function', 'onDispose expects a callback');

		const hook: WorldHook = world => callback(world);
		const hooks = this.#disposeHooks ??= new Set();
		hooks.add(hook);

		return () => {
			hooks.delete(hook);
		};
	}

	/**
	 * Starts shutdown and returns its shared completion promise.
	 *
	 * @returns A promise for disposal of the world and its services.
	 */
	public dispose(): Promise<void> {
		if (!this.#disposal) {
			this.#disposal = this.#dispose(this.#activeTick, this.#pendingExecution);
		}

		return this.#disposal;
	}

	/**
	 * Waits for world shutdown through the asynchronous disposable protocol.
	 *
	 * @returns The same completion promise as dispose().
	 */
	async [Symbol.asyncDispose](): Promise<void> {
		await this.dispose();
	}

	/**
	 * @private
	 *
	 * Constructs the main world object used during initialization.
	 *
	 * @returns An instance whose services are populated by create().
	 */
	static #instantiate(): MainWorld {
		return new MainWorld(MainWorld.#instantiate as never);
	}

	/**
	 * @private
	 *
	 * Routes controls by descriptor without allocating scheduling slots for
	 * systems that run only during structural commits.
	 */
	#setEnabled(system: System | ReactiveSystem, enabled: boolean): void {
		if (system instanceof ReactiveSystem) {
			assert(this.#reactive, 'Reactive system is not registered in this world');
			this.#reactive.setEnabled(system, enabled);
			return;
		}

		assert(this.#executor, 'Scheduled systems are unavailable during startup');
		if (enabled) {
			this.#executor.enable(system);
		} else {
			this.#executor.disable(system);
		}
	}

	/**
	 * @private
	 *
	 * Executes exclusive work and publishes its effects before releasing the boundary.
	 *
	 * @typeParam TResult - Result of the operation after settlement.
	 * @param callback - Operation that resolves and invokes the caller's callback.
	 * @returns The operation's result after publication.
	 */
	async #runExecution<TResult>(callback: (world: World) => Promise<TResult>): Promise<TResult> {
		assert(!this.#tickFailed, 'The world tick failed');

		const sync = this.#sync;
		const pooledSync = sync instanceof PooledWorldSync ? sync : undefined;
		const pendingCommit = pooledSync?.pendingCommit;
		if (pendingCommit) {
			await pendingCommit;
		}

		try {
			return await callback(this);
		} finally {
			try {
				if (sync.hasPendingChanges()) {
					await sync.commit(pooledSync?.hasPendingWorkerCommands ?? false);
				}
			} catch (error) {
				this.#tickFailed = true;
				sync.abort();
				throw error;
			}
		}
	}

	/**
	 * @private
	 *
	 * Waits for in-flight work and disposes the world's owned services.
	 *
	 * @param tick - Tick in flight when shutdown started, if any.
	 * @param execution - Last accepted one-off operation, if any.
	 * @returns A promise for completion of the cleanup.
	 */
	async #dispose(tick?: Promise<void>, execution?: Promise<void>): Promise<void> {
		await tick?.catch(() => {});
		this.#afterTickHooks = undefined;
		if (execution) {
			await execution;
		}

		const errors: unknown[] = [];
		try {
			if (this.#sync instanceof PooledWorldSync) {
				await this.#sync.close();
			}

			this.#commands.setReactiveExecutor(undefined);
			if (this.#disposeHooks) {
				for (const callback of this.#disposeHooks) {
					this.#disposeHooks.delete(callback);
					try {
						await callback(this);
					} catch (error) {
						errors.push(error);
					}
				}
			}

			try {
				this.#executor?.dispose();
			} catch (error) {
				errors.push(error);
			}
			this.#sync.dispose();
			const pool = this.#threads.ecs;
			if (pool && !pool.isTerminated) {
				await pool.all('dispose');
			}
		} catch (error) {
			errors.push(error);
		} finally {
			try {
				this.#systemBindings?.dispose();
			} catch (error) {
				errors.push(error);
			}
			try {
				this.#reactive?.dispose();
				this.#reactive = undefined;
			} catch (error) {
				errors.push(error);
			}
			try {
				this.#resources.dispose();
			} catch (error) {
				errors.push(error);
			} finally {
				this.#threads.dispose();
				this.#commands.dispose();
				this.#registry.dispose();
				this.#events.dispose();
				this.#isDisposed = true;
			}
		}

		if (errors.length === 1) {
			throw errors[0];
		}
		if (errors.length > 1) {
			throw new AggregateError(errors, 'World disposal failed');
		}
	}

	/**
	 * @private
	 *
	 * Registers component descriptors in their builder order.
	 *
	 * @param world - World receiving the registrations.
	 * @param components - Descriptors to register.
	 */
	static #registerComponents(world: MainWorld, components: Component[]): void {
		for (const component of components) {
			world.#registry.registerComponent(component);
		}
	}

	/**
	 * @private
	 *
	 * Registers event descriptors in their builder order.
	 *
	 * @param world - World receiving the registrations.
	 * @param events - Event descriptors to register.
	 */
	static #registerEvents(world: MainWorld, events: EventDescriptor[]): void {
		for (const descriptor of events) {
			world.#events.register(descriptor);
		}
	}

	/**
	 * @private
	 *
	 * Registers dedicated threads declared by the builder.
	 *
	 * @param world - World receiving the registrations.
	 * @param threads - Dedicated thread descriptors to register.
	 */
	static #registerThreads(world: MainWorld, threads: Thread[]): void {
		for (const thread of threads) {
			world.#threads.dedicated.register(thread);
		}
	}
}
