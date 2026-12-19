import { assert } from '@dark-star/misc';
import { Entity, EcsSingleton, ComponentRegistry } from '@dark-star/entities';
import type { Component, ComponentId, QueryRegistry } from '@dark-star/entities';

import { EventRegistry } from '../event';
import type { EventDescriptor } from '../event';
import type { EventChange, EventCountsBuffer } from '../event/event-registry';
import type { ResourceDescriptor } from '../resource';
import { ResourceStore } from '../resource/resource-store';
import type { ResourceDelta, ResourceFactoryOverride } from '../resource/resource-store';
import type { System } from '../system';
import { SystemParameterBindings } from '../system/system-parameter-bindings';
import type { WorldContext } from '../world/world';
import { WorldRevisions } from '../world/world-revisions';
import { WorkerCommandBuffer } from '../commands/command-buffer';

import { WorkerExecutor } from './worker-executor';
import { WorkerTableRegistry } from './worker-table-registry';
import { WorkerRegistry } from './worker-registry';

/**
 * World context that runs systems against mirrored metadata and shared component storage.
 */
export class WorkerWorld implements WorldContext, Disposable {
	/**
	 * Component descriptors in the order used by this operation.
	 */
	public readonly components: ComponentRegistry;
	/**
	 * Tables included in the current match set or operation.
	 */
	public readonly tables: WorkerTableRegistry;
	/**
	 * Registry used to resolve world-local storage or component IDs.
	 */
	public readonly registry: WorkerRegistry;
	/**
	 * Buffer recording this worker's deferred structural commands.
	 */
	public readonly commands: WorkerCommandBuffer;
	/**
	 * Systems in their world registration order.
	 */
	public readonly systems: System[];
	/**
	 * System descriptors in the registration order shared with main.
	 */
	public readonly systemOrder: System[];
	/**
	 * Component descriptors used to align published world-local IDs.
	 */
	public readonly componentOrder: Component[];
	/**
	 * Event descriptors in the registration order shared with main.
	 */
	public readonly eventOrder: EventDescriptor[];
	/**
	 * @internal
	 *
	 * Read access to the main world's published revision sequence.
	 */
	public revisions = new WorldRevisions();
	/**
	 * @private
	 *
	 * Resource descriptors or instances registered with this world.
	 */
	readonly #resources: ResourceStore;
	/**
	 * @private
	 *
	 * Registered event streams or descriptors for this world.
	 */
	#events = new EventRegistry();
	/**
	 * @private
	 *
	 * Whether authoritative component IDs have been installed.
	 */
	#componentsReady = false;
	/**
	 * @private
	 *
	 * Whether shared resource initialization has finished.
	 */
	#resourcesReady: boolean;
	/**
	 * @private
	 *
	 * Worker executor created on demand after required initialization.
	 */
	#executor: WorkerExecutor | null = null;
	/** Shared state and local parameter bindings for this worker. */
	#systemBindings?: SystemParameterBindings;

	/**
	 * Initializes worker-local services and records descriptors in bootstrap order.
	 *
	 * @param components - Component descriptors matching main-world registration order.
	 * @param systems - All systems in the shared order, including main-only entries.
	 * @param events - Event descriptors in their shared registration order.
	 * @param resources - Resource descriptors in their shared registration order.
	 * @param resourceFactories - Local creation callbacks supplied by the bootstrap.
	 */
	constructor(
		components: readonly Component[] = [],
		systems: readonly System[] = [],
		events: readonly EventDescriptor[] = [],
		resources: readonly ResourceDescriptor[] = [],
		resourceFactories?: ReadonlyMap<ResourceDescriptor, ResourceFactoryOverride>
	) {
		this.components = new ComponentRegistry();
		this.tables = new WorkerTableRegistry(this.components);
		this.registry = new WorkerRegistry(this.components, this.tables);
		this.commands = new WorkerCommandBuffer(this.components);

		this.componentOrder = [Entity, EcsSingleton, ...components];
		this.systemOrder = [...systems];
		this.systems = systems.filter((system) => system.canRunInWorker);
		this.eventOrder = [...events];
		this.#resources = new ResourceStore(resources, resourceFactories);
		this.#resourcesReady = resources.length === 0;
	}

	/**
	 * Exposes the executor initialized for this worker's registered systems.
	 *
	 * @returns The worker's system executor.
	 */
	public get executor(): WorkerExecutor {
		assert(this.#componentsReady && this.#resourcesReady, 'Worker executor is not initialized');

		if (!this.#executor) {
			this.#systemBindings ??= SystemParameterBindings.allocate(this.systemOrder, false);
			this.#executor = new WorkerExecutor(this);
		}
		return this.#executor;
	}

	/** @internal Bindings supplied to the worker executor. */
	public get systemBindings(): SystemParameterBindings | undefined {
		return this.#systemBindings;
	}

	/**
	 * Exposes lookup for resource instances created on this worker.
	 *
	 * @returns The worker-local resource lookup surface.
	 */
	public get resources(): WorldContext['resources'] {
		return this.#resources;
	}

	/**
	 * Exposes the event registry once the producer is initialized.
	 *
	 * @returns The worker's event streams.
	 */
	public get events(): EventRegistry {
		return this.#events;
	}

	/**
	 * Exposes queries against the mirrored tables.
	 *
	 * @returns The worker-local query registry.
	 */
	public get queries(): QueryRegistry {
		return this.registry.queries;
	}

	/**
	 * @internal
	 *
	 * Binds storage revisions and system checkpoints before attaching page views.
	 *
	 * @param revisionBuffer - Main-world clock and system checkpoints in registration order.
	 */
	public initializePageChanges(revisionBuffer: ArrayBufferLike): void {
		this.revisions = new WorldRevisions(revisionBuffer);
		this.tables.trackChanges = true;
	}

	/**
	 * Associates local bootstrap descriptors with component IDs assigned by main.
	 *
	 * @param componentIds - Authoritative IDs in shared descriptor registration order.
	 */
	public syncComponentIds(componentIds: readonly ComponentId[]): void {
		const order = this.componentOrder;
		assert(componentIds.length === order.length, 'Component ID count does not match component order');

		for (let i = 0; i < componentIds.length; i++) {
			this.components.register(order[i], componentIds[i]);
		}

		this.#componentsReady = true;
	}

	/**
	 * Creates shared resource instances, applies initial deltas, and binds systems
	 * to the main world's state storage.
	 *
	 * @param changes - Startup state received from the main world.
	 * @param systemStateBuffer - Shared state allocated by the main world.
	 */
	public initializeResources(changes: readonly ResourceDelta[] = [], systemStateBuffer?: ArrayBufferLike): void {
		assert(this.#componentsReady, 'Worker components are not initialized');

		assert(!this.#executor || !systemStateBuffer, 'Worker system state is already initialized');
		this.#systemBindings ??= SystemParameterBindings.attach(this.systemOrder, systemStateBuffer);
		this.#resources.initializeShared(this, changes);
		this.#resourcesReady = true;
		this.#executor ??= new WorkerExecutor(this);
	}

	/**
	 * Creates event streams for the assigned worker producer and applies initial state.
	 *
	 * @param producer - Lane ID owned by this worker.
	 * @param changes - Published lane state available at worker startup.
	 * @param sharedCounts - Shared publication state from the main world.
	 */
	public initializeEvents(
		producer: number,
		changes?: readonly EventChange[],
		sharedCounts?: EventCountsBuffer
	): void {
		this.#events = new EventRegistry({ useSharedBuffer: true, producer, sharedCounts });
		for (const descriptor of this.eventOrder) {
			this.#events.register(descriptor);
		}
		if (changes) {
			this.#events.applyChanges(changes);
		}
		this.#events.refreshSharedCounts();
	}

	/**
	 * Collects deltas emitted by resource instances on this worker.
	 *
	 * @returns Pending resource changes, or undefined when there are none.
	 */
	public drainResourceChanges(): ResourceDelta[] | undefined {
		return this.#resources.drainChanges();
	}

	/**
	 * Applies worker-visible resource deltas in publication order.
	 *
	 * @param changes - Published changes to apply to this world or registry.
	 * @param localProducer - Producer ID to skip when a delta is already reflected locally.
	 */
	public applyResourceChanges(changes: readonly ResourceDelta[], localProducer?: number): void {
		this.#resources.applyChanges(changes, localProducer);
	}

	/**
	 * Checks registration counts against the expected main-world values.
	 *
	 * @throws If registrations differ.
	 * @param systemCount - Number of systems registered by main.
	 * @param eventCount - Number of event descriptors registered by main.
	 * @param resourceCount - Number of resource descriptors registered by main.
	 */
	public assertOrderCounts(systemCount: number, eventCount: number, resourceCount = 0): void {
		assert(systemCount === this.systemOrder.length, 'System count does not match system order');
		assert(eventCount === this.eventOrder.length, 'Event count does not match event order');
		assert(resourceCount === this.#resources.count, 'Resource count does not match resource order');
	}

	/**
	 * Records a component descriptor for binding to a main-world ID.
	 *
	 * @param component - Component descriptor or the registered ID where supported.
	 */
	public registerComponentDescriptor(component: Component): void {
		this.componentOrder.push(component);
	}

	/**
	 * Records a system's place in registration order and keeps its worker callback when eligible.
	 *
	 * @param system - Registered system whose execution is configured.
	 */
	public registerSystem(system: System): void {
		this.systemOrder.push(system);
		if (system.canRunInWorker) {
			this.systems.push(system);
		}
	}

	/**
	 * Records an event descriptor before producer-specific event setup.
	 *
	 * @param descriptor - Registered descriptor being resolved or configured.
	 */
	public registerEvent(descriptor: EventDescriptor): void {
		this.eventOrder.push(descriptor);
	}

	/**
	 * Disposes worker services and discards the replica's local views.
	 */
	public dispose(): void {
		const errors: unknown[] = [];
		try {
			this.#executor?.dispose();
		} catch (error) {
			errors.push(error);
		}
		this.#executor = null;
		this.#componentsReady = false;
		this.#resourcesReady = false;

		try {
			this.#systemBindings?.dispose();
		} catch (error) {
			errors.push(error);
		}
		try {
			this.#resources.dispose();
		} catch (error) {
			errors.push(error);
		} finally {
			this.systems.length = 0;
			this.systemOrder.length = 0;
			this.componentOrder.length = 0;
			this.eventOrder.length = 0;
			this.commands.dispose();
			this.#events.dispose();
			this.tables.dispose();
			this.components.dispose();
			this.registry.dispose();
		}
		if (errors.length === 1) {
			throw errors[0];
		}
		if (errors.length > 1) {
			throw new AggregateError(errors, 'Worker world disposal failed');
		}
	}

	/**
	 * Disposes the worker world through the disposable protocol.
	 */
	[Symbol.dispose](): void {
		this.dispose();
	}
}
