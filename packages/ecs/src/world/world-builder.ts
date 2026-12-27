import { assert, isPromiseLike, IS_WORKER } from '@dark-star/misc';
import type { Component, ComponentWriteData, SingletonComponent } from '@dark-star/entities';

import type { EventDescriptor } from '../event';
import type { Plugin } from '../plugin';
import type { ResourceDescriptor } from '../resource';
import type { ResourceFactoryOverride } from '../resource/resource-store';
import type { ExecutorClass, System } from '../system';
import { Phase, PhaseSchedule, Startup, Tick } from '../system/phase';
import { ReactiveSystem } from '../system/reactive-system';
import type { ParametersOf } from '../system/system';
import type { SystemParameters } from '../system/system-parameter';
import type { Thread } from '../threads';
import { WorkerWorld } from '../worker/worker-world';

import { MainWorld } from './main-world';
import type { WorldOptions } from './main-world';
import { Time } from './time.singleton';
import type { World, WorldContext } from './world';

/**
 * Collects descriptors and builds the world that executes them.
 *
 * @remarks Register matching descriptors in the same order when the bootstrap runs on main and
 *   on workers.
 * @typeParam TWorld - World context used to resolve the declared parameters.
 */
export class WorldBuilder<TWorld extends WorldContext = World> {
    /**
     * @private
     *
     * Component descriptors in the order used by this operation.
     */
    readonly #components = new Set<Component>([Time]);
    /**
     * @private
     *
     * Initial singleton field values to apply after component registration.
     */
    readonly #singletons = new Map<SingletonComponent<any>, ComponentWriteData<SingletonComponent<any>>>();
	/**
	 * @private
	 *
	 * A descriptor can belong to a different phase in each builder. Insertion
	 * order determines tick indices independently of lifecycle registrations.
	 */
	readonly #systems = new Map<System, Phase>();
	/**
	 * @private
	 *
	 * Main-thread subscriptions have their own registration order. Keeping
	 * them separate preserves scheduled system indices on every worker.
	 */
	#reactiveSystems?: Set<ReactiveSystem>;
    /**
     * @private
     *
     * Plugin descriptors in the order they were added.
     */
    readonly #plugins = new Set<Plugin<TWorld>>();
    /**
     * @private
     *
     * Whether plugin setup failed after it could have made partial registrations.
     */
    #pluginSetupFailed = false;
    /**
     * @private
     *
     * Registered event streams or descriptors for this world.
     */
    readonly #events = new Set<EventDescriptor>();
    /**
     * @private
     *
     * Resource descriptors or instances registered with this world.
     */
    readonly #resources = new Set<ResourceDescriptor>();
    /**
     * @private
     *
     * Factories that replace a descriptor's default creation callback for this builder.
     */
    readonly #resourceFactories = new Map<ResourceDescriptor, ResourceFactoryOverride>();
    /**
     * @private
     *
     * Dedicated thread descriptors selected for the world.
     */
    readonly #threads = new Set<Thread>();
    /**
     * @private
     *
     * Constructs the selected kind of world from the builder's registrations.
     *
     * @param options - Collected descriptors and thread configuration.
     * @returns The local world, or a promise for a world that requires worker startup.
     */
    readonly #create: (options: WorldOptions<TWorld>) => TWorld | Promise<TWorld>;
    /**
     * @private
     *
     * Requested worker count when greater than one. One selects main-thread execution.
     */
    #threadCount = 1;
    /**
     * @private
     *
     * Optional bootstrap module used by workers to reconstruct registrations.
     */
    #bootstrapPath?: string;
    /**
     * @private
     *
     * Optional executor class selected for the build.
     */
    #executor?: ExecutorClass;

    /**
     * Starts a builder with the built-in clock and the supplied world creation function.
     *
     * @param create - Factory called with the final registrations and thread options.
     */
    constructor(create: (options: WorldOptions<TWorld>) => TWorld | Promise<TWorld>) {
        this.#create = create;
    }

    /**
     * Configures ECS workers and the module used to bootstrap them.
     *
     * @remarks
     * Use the same module for the main and worker worlds. A value greater than one
     * requests that many workers in addition to the main thread. If shared memory is
     * unavailable, the world falls back to running on the main thread.
     *
     * @param count - Worker count when greater than one, or one for main-thread execution.
     * @param bootstrapPath - Module URL whose default export is a builder or a factory returning a builder or world.
     * @returns This builder for chaining.
     */
    public useThreads(count: number, bootstrapPath: string): this;
    /**
     * Configures a single-threaded world.
     *
     * @param count - One thread, the calling thread.
     * @param bootstrapPath - Optional bootstrap URL for this configuration.
     * @returns This builder for chaining.
     */
    public useThreads(count: 1, bootstrapPath?: string): this;
    /**
     * Stores thread configuration for the eventual world build.
     *
     * @param count - Worker count when greater than one, or one for main-thread execution.
     * @param bootstrapPath - Bootstrap module used when ECS workers are started.
     * @returns This builder.
     */
    public useThreads(count: number, bootstrapPath?: string): this {
        this.#threadCount = count;
        this.#bootstrapPath = bootstrapPath;
        return this;
    }

    /**
     * Runs a plugin's setup immediately, once per builder.
     *
     * @remarks Setup can install other plugins through this same builder.
     *   Register asynchronous initialization in {@link Startup}.
     *   If setup throws, start with a new builder.
     * @param plugin - Descriptor created with `plugin()`.
     * @returns This builder after the plugin runs.
     */
    public addPlugin(plugin: Plugin<TWorld>): this {
        assert(
            typeof plugin === 'object' && typeof plugin?.setup === 'function',
            'Pass a descriptor created with plugin() to addPlugin()'
        );
        if (this.#plugins.has(plugin)) {
            return this;
        }

        this.#plugins.add(plugin);
        try {
            const setup = plugin.setup;
            const result = setup(this);
            if (isPromiseLike(result)) {
                // Consume a possible rejection after reporting the invalid setup.
                void Promise.resolve(result).catch(() => undefined);
				assert(false, 'Plugin setup must be synchronous. Register an asynchronous system in Startup.');
            }
        } catch (error) {
            this.#pluginSetupFailed = true;
            throw error;
        }
        return this;
    }

    /**
     * Selects the executor class used for the main world's system schedule.
     *
     * @param executor - Constructor for the custom executor.
     * @returns This builder.
     */
    public useExecutor(executor: ExecutorClass): this {
        this.#executor = executor;
        return this;
    }

    /**
     * Registers a resource descriptor in world-local registration order.
     *
     * @param descriptor - Resource whose instance will be created when the world builds.
     * @returns This builder.
     */
    public registerResource(descriptor: ResourceDescriptor): this;
    /**
     * Registers a resource with a world-local creation callback.
     *
     * @remarks The callback receives the descriptor's resolved dependencies and
     *   must return a compatible instance. The descriptor's identity, dependencies,
     *   thread placement, and scheduling conflicts remain in effect. Registering
     *   the descriptor again without a factory retains the configured callback.
     *   For shared resources, configure the factory in the shared bootstrap.
     * @typeParam TResource - Resource instance type.
     * @typeParam TDependencies - Dependency tuple declared by the descriptor.
     * @typeParam TMainThread - Whether creation is restricted to the main world.
     * @param descriptor - Resource to register.
     * @param factory - Creation callback for worlds built from this builder.
     * @returns This builder.
     */
    public registerResource<TResource, TDependencies extends SystemParameters, TMainThread extends boolean>(
        descriptor: ResourceDescriptor<TResource, TDependencies, TMainThread>,
        factory: (...dependencies: ParametersOf<TDependencies>) => NoInfer<TResource>
    ): this;
    public registerResource(descriptor: ResourceDescriptor, factory?: ResourceFactoryOverride): this {
        this.#resources.add(descriptor);
        if (factory !== undefined) {
            this.#resourceFactories.set(descriptor, factory);
        }
        return this;
    }

    /**
     * Registers a singleton and an initial value for its component row.
     *
     * @typeParam T - Component descriptor carrying the schema and storage type.
     * @param component - Singleton descriptor to register.
     * @param initial - Initial field values for the singleton.
     * @returns This builder.
     */
    public registerComponent<T extends SingletonComponent<any>>(component: T, initial: ComponentWriteData<T>): this;
    /**
     * Registers a component descriptor for use in entities and queries.
     *
     * @param component - Descriptor to register in the world.
     * @returns This builder.
     */
    public registerComponent(component: Component): this;
    /**
     * Records a component plus any supplied singleton initialization data.
     *
     * @param component - Component or singleton descriptor to register.
     * @param initial - Optional initial singleton fields.
     * @returns This builder.
     */
    public registerComponent(component: Component, initial?: ComponentWriteData<SingletonComponent<any>>): this {
        this.#components.add(component);
        if (initial !== undefined) {
            this.#singletons.set(component as SingletonComponent<any>, initial);
        }
        return this;
    }

	/**
	 * Registers a system for a world operation or a structural transition.
	 *
	 * @remarks
	 * Ordinary systems default to {@link Tick}. Reactive systems handle matching
	 * additions and removals during commits, including startup commands.
	 *
	 * @param system - Descriptor whose parameters are resolved at build time.
	 * @returns This builder for chaining.
	 */
	public registerSystem(system: System | ReactiveSystem): this;
	/**
	 * Assigns a system to a built-in or nested phase in this builder.
	 *
	 * @remarks
	 * The builder discovers parent phases and their ordering links automatically.
	 * Repeating the same registration is harmless. A system can belong to one
	 * phase per builder, including the one-shot Startup and Dispose schedules.
	 *
	 * @param system - Descriptor to execute in this phase.
	 * @param phase - Group for this registration. Defaults to {@link Tick}.
	 * @returns This builder for chaining.
	 */
	public registerSystem(system: System, phase?: Phase): this;
	public registerSystem(system: System | ReactiveSystem, phase?: Phase): this {
		if (system instanceof ReactiveSystem) {
			assert(phase === undefined, 'Reactive systems run during commits and cannot have a phase');
			(this.#reactiveSystems ??= new Set()).add(system);
		} else {
			phase ??= Tick;
			assert(phase instanceof Phase, 'Expected a system phase');
			const previous = this.#systems.get(system);
			assert(!previous || previous === phase, 'System already registered in another phase');
			this.#systems.set(system, phase);
		}

		return this;
	}

    /**
     * Registers an event stream descriptor in world-local order.
     *
     * @param descriptor - Event descriptor to register.
     * @returns This builder.
     */
	public registerEvent(descriptor: EventDescriptor<any>): this {
        this.#events.add(descriptor);
        return this;
    }

    /**
     * Registers a dedicated thread descriptor.
     *
     * @param thread - Thread to create alongside the world.
     * @returns This builder.
     */
    public registerThread(thread: Thread): this {
        this.#threads.add(thread);
        return this;
    }

	/**
	 * Builds a snapshot of the registrations. Only recurring systems receive
	 * worker indices, so one-shot systems never shift the worker's dispatch IDs.
	 *
	 * @returns A promise for the initialized world.
	 * @throws If a dependency would reverse the world lifecycle.
	 */
	public async build(): Promise<TWorld> {
		assert(!this.#pluginSetupFailed, 'Cannot build a world after plugin setup failed');
		const systems: System[] = [];
		const startup: System[] = [];
		const dispose: System[] = [];
		let phases: Map<System, Phase> | undefined;
		for (const [descriptor, phase] of this.#systems) {
			for (const earlier of descriptor.afterSystems) {
				const source = this.#systems.get(earlier);
				assert(!source || source.schedule <= phase.schedule, 'System dependency reverses the world lifecycle');
			}
			for (const later of descriptor.beforeSystems) {
				const target = this.#systems.get(later);
				assert(!target || target.schedule >= phase.schedule, 'System dependency reverses the world lifecycle');
			}

			if (phase !== Tick) {
				(phases ??= new Map()).set(descriptor, phase);
			}
			if (phase.schedule === PhaseSchedule.Startup) {
				startup.push(descriptor);
			} else if (phase.schedule === PhaseSchedule.Dispose) {
				dispose.push(descriptor);
			} else {
				systems.push(descriptor);
			}
		}

		return this.#create({
			threadCount: this.#threadCount,
			bootstrapPath: this.#bootstrapPath,
			executor: this.#executor,
			components: [...this.#components],
			singletons: new Map(this.#singletons).set(Time, { deltaSeconds: 0, elapsedSeconds: 0, tick: 0 }),
			systems,
			phases,
			startup,
			dispose,
			reactiveSystems: this.#reactiveSystems && [...this.#reactiveSystems],
			plugins: [...this.#plugins],
			events: [...this.#events],
			resources: [...this.#resources],
			resourceFactories: new Map(this.#resourceFactories),
			threads: [...this.#threads]
		});
	}
}

/**
 * @internal
 *
 * Constructs the worker world from registrations supplied by the bootstrap.
 *
 * @param options - World settings containing component, system, event, and resource
 *   descriptors.
 * @returns The worker-local world.
 */
const buildWorker = <TWorld extends WorldContext>({
    components, systems, events, resources, resourceFactories
}: WorldOptions<TWorld>): WorkerWorld => new WorkerWorld(components, systems, events, resources, resourceFactories);

/**
 * Builds a world that resolves parameters against worker-local state.
 */
export class WorkerWorldBuilder extends WorldBuilder<WorkerWorld> {
    /**
     * Creates an empty builder using the worker-world factory.
     */
    constructor() {
        super(buildWorker);
    }
}

/**
 * Creates a builder that always constructs a worker world.
 *
 * @returns A builder for worker-local registrations.
 */
export const createWorkerWorld = (): WorkerWorldBuilder => new WorkerWorldBuilder();

/**
 * Creates a builder that selects main or worker construction from the calling context.
 *
 * @returns A builder for the shared bootstrap.
 */
export const createWorld = (): WorldBuilder =>
    new WorldBuilder((options) => {
        // ECS workers call the same bootstrap as main and consume the worker world internally.
        if (IS_WORKER && options.bootstrapPath) {
            return buildWorker(options) as unknown as World;
        }
        return MainWorld.create(options);
    });
