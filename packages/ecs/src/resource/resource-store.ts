import { assert, isPromiseLike } from '@dark-star/misc';
import { SingletonComponent } from '@dark-star/entities';

import { isAccess } from '../access';
import { resolveParams } from '../system/resolve-params';
import { isSystemParameter } from '../system/system-parameter';
import type { World, WorldContext } from '../world/world';

import { ResourceDescriptor } from './resource';
import type { ResourceChanges, ResourceLifecycle } from './resource';

/**
 * @internal
 *
 * Creation states used to resolve resource dependencies and detect dependency cycles.
 */
const ResourceStatus = {
	/**
	 * Descriptor is registered and its instance has not been created yet.
	 */
	Registered: 0,
	/**
	 * Creation is in progress while resolving dependencies.
	 */
	Creating: 1,
	/**
	 * The local instance is available for lookup.
	 */
	Created: 2
} as const;

/**
 * @internal
 *
 * State of an entry while resources are being created.
 */
type ResourceStatus = (typeof ResourceStatus)[keyof typeof ResourceStatus];

/**
 * @internal
 *
 * World-local replacement for a registered descriptor's creation callback.
 * Receives the same resolved dependencies as the descriptor's default factory.
 */
export type ResourceFactoryOverride = (...dependencies: any[]) => unknown;

/**
 * @internal
 *
 * Registration slot and creation state for one world-local resource instance.
 */
type ResourceEntry = {
	/**
	 * Identifier assigned by the owning registry.
	 */
	id: number;
	/**
	 * Registered descriptor being resolved or configured.
	 */
	descriptor: ResourceDescriptor;
	/**
	 * Optional creation callback supplied by the owning world builder.
	 */
	factory?: ResourceFactoryOverride;
	/**
	 * Creation state used to detect cycles and keep lookup from returning a partial instance.
	 */
	status: ResourceStatus;
	/**
	 * Value supplied for the operation.
	 */
	value?: unknown;
};

/**
 * @internal
 *
 * A resource's pending change, labeled with its registration ID and optional publisher.
 */
export type ResourceDelta = {
	/**
	 * Identifier assigned by the owning registry.
	 */
	id: number;
	/**
	 * Resource-specific change payload supplied by the producer.
	 */
	delta: unknown;
	/**
	 * Identifier of the thread or lane publishing the change.
	 */
	producer?: number;
};

/**
 * Owns the world-local resource instances, their lifecycle, and publication state.
 */
export class ResourceStore implements Disposable {
	/**
	 * @private
	 *
	 * Maps descriptor identity to its registered resource entry.
	 */
	readonly #byDescriptor = new Map<ResourceDescriptor, ResourceEntry>();
	/**
	 * @private
	 *
	 * Resource entries in the shared registration order used by worker deltas.
	 */
	readonly #entries: ResourceEntry[] = [];
	/**
	 * @private
	 *
	 * Paired change hooks for resources that publish deltas.
	 */
	readonly #synced = new Map<number, ResourceChanges<unknown>>();
	/**
	 * @private
	 *
	 * Disposal hooks keyed by resource instance in creation order.
	 */
	readonly #disposers = new Map<object, () => void>();
	/**
	 * @private
	 *
	 * Published changes to apply to this world or registry.
	 */
	#changes: ResourceDelta[] | undefined;
	/**
	 * @private
	 *
	 * Whether disposal has started and resource state is no longer available.
	 */
	#disposed = false;

	/**
	 * Indexes resource descriptors by registration order before world initialization.
	 *
	 * @param descriptors - Registered descriptors in their shared order on main and workers.
	 * @param factories - World-local overrides for registered resource factories.
	 */
	constructor(
		descriptors: readonly ResourceDescriptor[] = [],
		factories?: ReadonlyMap<ResourceDescriptor, ResourceFactoryOverride>
	) {
		for (const descriptor of descriptors) {
			assert(descriptor instanceof ResourceDescriptor, 'Expected a resource descriptor');
			assert(!this.#byDescriptor.has(descriptor), 'Resource is already registered');

			const entry: ResourceEntry = {
				id: this.#entries.length,
				descriptor,
				factory: factories?.get(descriptor),
				status: ResourceStatus.Registered
			};

			this.#entries.push(entry);
			this.#byDescriptor.set(descriptor, entry);
		}
	}

	/**
	 * Reports the number of registered resource slots.
	 *
	 * @returns The number of registered descriptors.
	 */
	public get count(): number {
		return this.#entries.length;
	}

	/**
	 * Looks up the initialized instance for a descriptor.
	 *
	 * @throws If the descriptor is unregistered or its instance is not created.
	 * @typeParam TResource - World-local resource instance type.
	 * @param descriptor - Descriptor registered in this world.
	 * @returns The world-local instance.
	 */
	public get<TResource>(descriptor: ResourceDescriptor<TResource>): TResource {
		const entry = this.#entry(descriptor);
		assert(entry.status === ResourceStatus.Created, 'Resource is not initialized');

		return entry.value as TResource;
	}

	/**
	 * Creates all main-world resources, then runs their initialization hooks in dependency order.
	 *
	 * @param world - Main world supplying the dependencies.
	 * @returns A promise that resolves after all initialization hooks finish.
	 */
	public async initialize(world: World): Promise<void> {
		const initializers = new Map<ResourceLifecycle, NonNullable<ResourceLifecycle['init']>>();
		const collectInitializer = ({ value }: ResourceEntry): void => {
			const instance = value as ResourceLifecycle | null | undefined;
			if (typeof instance?.init === 'function') {
				initializers.set(instance, instance.init);
			}
		};

		for (const entry of this.#entries) {
			this.#create(entry, world, collectInitializer);
		}

		for (const [instance, init] of initializers) {
			const result = init.call(instance);
			if (isPromiseLike(result)) {
				await result;
			}
		}
	}

	/**
	 * Creates worker-capable resources and applies each initial delta before dependent resources
	 * are created.
	 *
	 * @param world - Worker context supplying local dependencies.
	 * @param changes - Initial deltas published by the main world.
	 */
	public initializeShared(world: WorldContext, changes: readonly ResourceDelta[]): void {
		const initial = new Map<number, ResourceDelta[]>();

		for (const change of changes) {
			const entry = this.#entries[change.id];
			assert(entry && !entry.descriptor.mainThreadOnly, 'Invalid initial shared resource change');

			const pending = initial.get(change.id);
			if (pending) {
				pending.push(change);
			} else {
				initial.set(change.id, [change]);
			}
		}

		const applyInitialChanges = (entry: ResourceEntry): void => {
			const changes = initial.get(entry.id);
			if (changes) {
				this.applyChanges(changes);
			}
		};

		for (const entry of this.#entries) {
			if (!entry.descriptor.mainThreadOnly) {
				this.#create(entry, world, applyInitialChanges);
			}
		}
	}

	/**
	 * Collects changes from resource hooks and tests whether any await publication.
	 *
	 * @returns True when at least one resource delta is pending.
	 */
	public hasPendingChanges(): boolean {
		this.#collectChanges();

		return this.#changes !== undefined;
	}

	/**
	 * Collects pending resource deltas and transfers them to the synchronizer.
	 *
	 * @returns The pending deltas, or undefined when there are none.
	 */
	public drainChanges(): ResourceDelta[] | undefined {
		this.#collectChanges();

		const changes = this.#changes;
		this.#changes = undefined;

		return changes;
	}

	/**
	 * Applies resource deltas in the supplied order.
	 *
	 * @throws If a change targets a resource without change handlers.
	 * @param changes - Changes to apply to registered resources.
	 * @param localProducer - Producer to skip when its own changes are already reflected locally.
	 */
	public applyChanges(changes: readonly ResourceDelta[], localProducer?: number): void {
		for (const { id, delta, producer } of changes) {
			if (localProducer !== undefined && localProducer === producer) {
				continue;
			}

			const sync = this.#synced.get(id);
			assert(sync, 'Resource has no change handlers');

			sync.applyChanges(delta);
		}
	}

	/**
	 * Disposes instances in reverse creation order and clears all registrations.
	 *
	 * @throws An AggregateError if one or more disposers failed.
	 */
	public dispose(): void {
		if (this.#disposed) {
			return;
		}

		this.#disposed = true;

		const disposers = Array.from(this.#disposers.values());
		const errors: unknown[] = [];

		for (let i = disposers.length - 1; i >= 0; i--) {
			try {
				disposers[i]();
			} catch (error) {
				errors.push(error);
			}
		}

		this.#disposers.clear();
		this.#synced.clear();
		this.#byDescriptor.clear();
		this.#entries.length = 0;
		this.#changes = undefined;

		if (errors.length > 0) {
			throw new AggregateError(errors, 'Resource disposal failed');
		}
	}

	/**
	 * Disposes this store through the disposable protocol.
	 */
	public [Symbol.dispose](): void {
		this.dispose();
	}

	/**
	 * @private
	 *
	 * Retrieves the registration entry for a descriptor.
	 *
	 * @throws If the descriptor is unregistered.
	 * @param descriptor - Registered descriptor being resolved or configured.
	 * @returns The descriptor's registered slot.
	 */
	#entry(descriptor: ResourceDescriptor): ResourceEntry {
		const entry = this.#byDescriptor.get(descriptor);
		assert(entry, 'Resource is not registered in this world');

		return entry;
	}

	/**
	 * @private
	 *
	 * Recursively creates a resource after ensuring its resource dependencies exist.
	 *
	 * @throws If the dependency graph contains a cycle.
	 * @param entry - Registration slot to initialize.
	 * @param world - World whose registry and services resolve this operation.
	 * @param onCreated - Receives each newly created entry in dependency order.
	 */
	#create(entry: ResourceEntry, world: WorldContext, onCreated: (entry: ResourceEntry) => void): void {
		if (entry.status === ResourceStatus.Created) {
			return;
		}

		assert(entry.status === ResourceStatus.Registered, 'Resource dependency cycle');

		entry.status = ResourceStatus.Creating;
		const { descriptor } = entry;

		for (const param of descriptor.dependencies) {
			const accessor = isAccess(param);
			const target = accessor ? param.target : param;

			if (!descriptor.mainThreadOnly) {
				assert(
					(accessor && target instanceof SingletonComponent) ||
						(isSystemParameter(target) && target.mainThreadOnly === false),
					'Shared resources require worker-resolvable dependencies'
				);
			}

			if (target instanceof ResourceDescriptor) {
				this.#create(this.#entry(target), world, onCreated);
			}
		}

		const dependencies = resolveParams(descriptor.dependencies, world);
		const value = entry.factory ? entry.factory(...dependencies) : descriptor.create(...dependencies);
		this.#store(entry, value);
		onCreated(entry);
	}

	/**
	 * @private
	 *
	 * Publishes the created instance to local lookup and registers its lifecycle hooks.
	 *
	 * @param entry - Slot for the instance.
	 * @param value - Value returned by the resource factory.
	 */
	#store(entry: ResourceEntry, value: unknown): void {
		entry.value = value;
		entry.status = ResourceStatus.Created;

		if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
			return;
		}

		this.#registerDisposer(value as ResourceLifecycle & Partial<Disposable>);

		if (!entry.descriptor.mainThreadOnly) {
			this.#registerSync(entry.id, value);
		}
	}

	/**
	 * @private
	 *
	 * Retains a single disposer for an instance that provides a disposal hook.
	 *
	 * @param value - Created resource instance with optional lifecycle hooks.
	 */
	#registerDisposer(value: ResourceLifecycle & Partial<Disposable>): void {
		if (this.#disposers.has(value)) {
			return;
		}

		const dispose = typeof value.dispose === 'function' ? value.dispose : value[Symbol.dispose];
		if (typeof dispose === 'function') {
			this.#disposers.set(value, dispose.bind(value));
		}
	}

	/**
	 * @private
	 *
	 * Validates and registers paired change hooks for a worker-capable resource.
	 *
	 * @param id - Registration index matching on main and workers.
	 * @param value - Resource instance to inspect for hooks.
	 */
	#registerSync(id: number, value: object): void {
		const canDrain = 'drainChanges' in value;
		const canApply = 'applyChanges' in value;

		if (!canDrain && !canApply) {
			return;
		}

		assert(
			canDrain && typeof value.drainChanges === 'function' && canApply && typeof value.applyChanges === 'function',
			'A shared resource may omit both change hooks. If it defines either one, both drainChanges() and applyChanges() are required.'
		);

		this.#synced.set(id, value as ResourceChanges<unknown>);
	}

	/**
	 * @private
	 *
	 * Runs registered change drains and retains emitted deltas until publication.
	 */
	#collectChanges(): void {
		for (const [id, sync] of this.#synced) {
			const delta = sync.drainChanges();

			if (delta !== undefined) {
				this.#changes ??= [];
				this.#changes.push({ id, delta });
			}
		}
	}
}
