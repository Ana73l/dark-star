import { assert } from '@dark-star/misc';
import type {
	BulkSpawnInitializer,
	Component,
	ComponentId,
	ComponentRegistry,
	ComponentWriteData,
	EntityId,
	Prefab,
	Registry,
	SpawnInitializer,
	SpawnSelection,
	SpawnShape
} from '@dark-star/entities';

import type { SharedParameter } from '../system/system-parameter';
import type { ReactiveExecutor } from '../system/executors/reactive-executor';
import type { WorldContext } from '../world/world';

import { CommandStream } from './command-stream';

/**
 * Records structural changes that take effect when the world commits commands.
 *
 * @remarks A returned temporary ID can be used in commands in the same buffer before the entity
 *   has a live ID.
 */
export interface EntityCommandBuffer {
	/**
	 * Number of active entries.
	 */
	readonly length: number;
	/**
	 * Queues an entity with no components.
	 *
	 * @returns A temporary entity ID for subsequent commands.
	 */
	spawn(): EntityId;
	/** Queues one entity from a component list. The callback receives data views in list order. */
	spawn<const T extends readonly Component[]>(components: T, initialize?: SpawnInitializer<T>): EntityId;

	/** Queues one complete prefab instance with its declared defaults and returns its root's temporary ID. */
	spawn(prefab: Prefab): EntityId;

	/**
	 * Initializes selected views immediately and queues the whole instance for the next commit.
	 *
	 * @param prefab - Reusable recipe with optional nested instances.
	 * @param selection - Root components and related groups selected with `from()`.
	 * @param initialize - Synchronous callback receiving writable views in selection order.
	 * @returns The temporary ID of the root. Views are valid only during the callback.
	 */
	spawn<T extends readonly Component[], const S extends readonly SpawnSelection<NoInfer<T>>[]>(
		prefab: Prefab<T>, selection: S, initialize: SpawnInitializer<S>
	): EntityId;

	/** Queues a batch from a component list. The callback receives the zero-based row index last. */
	spawn<const T extends readonly Component[]>(
		count: number, components: T, initialize?: BulkSpawnInitializer<T>
	): void;

	/** Queues the requested number of independent root instances, each with its own related entities. */
	spawn(count: number, prefab: Prefab): void;

	/**
	 * Queues a batch of prefab instances with per-root overrides.
	 *
	 * @param count - Number of roots, excluding their related entities.
	 * @param prefab - Shared recipe for each instance.
	 * @param selection - Writable root and related views to expose.
	 * @param initialize - Called once per root after defaults, with its zero-based index last.
	 */
	spawn<T extends readonly Component[], const S extends readonly SpawnSelection<NoInfer<T>>[]>(
		count: number, prefab: Prefab<T>, selection: S, initialize: BulkSpawnInitializer<S>
	): void;

	/**
	 * Queues the destruction of an entity and release of its live ID at commit.
	 *
	 * @param entityId - Entity ID including its generation.
	 */
	destroy(entityId: EntityId): void;
	/**
	 * Queues a component addition or a data update if the component is already present.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor or the registered ID where supported.
	 * @param data - Optional fields to write when applying the attachment.
	 */
	attach(entityId: EntityId, component: Component | ComponentId, data?: ComponentWriteData<any>): void;
	/**
	 * Queues removal of the specified component from the entity.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor or the registered ID where supported.
	 */
	detach(entityId: EntityId, component: Component | ComponentId): void;
	/**
	 * Discards queued commands and their temporary IDs.
	 */
	clear(): void;
}

/**
 * @internal
 *
 * Provides the shared recording interface over a local or worker command stream.
 */
abstract class CommandBuffer implements EntityCommandBuffer, Disposable {
	/**
	 * Stream owning the corresponding records.
	 */
	protected readonly stream = new CommandStream();

	/**
	 * Reports the number of recorded commands, counting each bulk spawn as one command.
	 *
	 * @returns The number of queued records.
	 */
	public get length(): number {
		return this.stream.length;
	}

	/**
	 * Records an empty spawn in the underlying stream.
	 *
	 * @returns The temporary ID allocated by the stream.
	 */
	public spawn(): EntityId;
	/** Queues one entity from a component list. The callback receives data views in list order. */
	public spawn<const T extends readonly Component[]>(components: T, initialize?: SpawnInitializer<T>): EntityId;

	/** Queues one complete prefab instance with its declared defaults and returns its root's temporary ID. */
	public spawn(prefab: Prefab): EntityId;

	/**
	 * Initializes selected views immediately and queues the whole instance for the next commit.
	 *
	 * @param prefab - Reusable recipe with optional nested instances.
	 * @param selection - Root components and related groups selected with `from()`.
	 * @param initialize - Synchronous callback receiving writable views in selection order.
	 * @returns The temporary ID of the root. Views are valid only during the callback.
	 */
	public spawn<T extends readonly Component[], const S extends readonly SpawnSelection<NoInfer<T>>[]>(
		prefab: Prefab<T>, selection: S, initialize: SpawnInitializer<S>
	): EntityId;

	/** Queues a batch from a component list. The callback receives the zero-based row index last. */
	public spawn<const T extends readonly Component[]>(
		count: number, components: T, initialize?: BulkSpawnInitializer<T>
	): void;

	/** Queues the requested number of independent root instances, each with its own related entities. */
	public spawn(count: number, prefab: Prefab): void;

	/**
	 * Queues a batch of prefab instances with per-root overrides.
	 *
	 * @param count - Number of roots, excluding their related entities.
	 * @param prefab - Shared recipe for each instance.
	 * @param selection - Writable root and related views to expose.
	 * @param initialize - Called once per root after defaults, with its zero-based index last.
	 */
	public spawn<T extends readonly Component[], const S extends readonly SpawnSelection<NoInfer<T>>[]>(
		count: number, prefab: Prefab<T>, selection: S, initialize: BulkSpawnInitializer<S>
	): void;

	public spawn(
		shapeOrCount?: SpawnShape | number,
		shapeOrInitialize?: SpawnShape | readonly SpawnSelection[] | ((...args: any[]) => void),
		selectionOrInitialize?: readonly SpawnSelection[] | ((...args: any[]) => void),
		initialize?: (...args: any[]) => void
	): EntityId | void {
		if (typeof shapeOrCount === 'number') {
			assert(Number.isSafeInteger(shapeOrCount) && shapeOrCount >= 0, 'Invalid spawn count');
			assert(shapeOrInitialize && typeof shapeOrInitialize !== 'function', 'Bulk spawning requires a shape');

			this.stream.spawnBatch(shapeOrInitialize as SpawnShape, shapeOrCount, selectionOrInitialize, true, initialize);
			return;
		}

		if (shapeOrCount) {
			return this.stream.spawnBatch(shapeOrCount, 1, shapeOrInitialize as readonly SpawnSelection[], false,
				selectionOrInitialize as (...args: any[]) => void);
		}

		return this.stream.spawn();
	}

	/**
	 * Records a destruction in the underlying stream.
	 *
	 * @param entityId - Entity ID including its generation.
	 */
	public destroy(entityId: EntityId): void {
		this.stream.destroy(entityId);
	}

	/**
	 * Records an attachment and its optional payload in the underlying stream.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor or the registered ID where supported.
	 * @param data - Component field values supplied for the operation.
	 */
	public attach(entityId: EntityId, component: Component | ComponentId, data?: ComponentWriteData<any>): void {
		this.stream.attach(entityId, component, data);
	}

	/**
	 * Records a component removal in the underlying stream.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor or the registered ID where supported.
	 */
	public detach(entityId: EntityId, component: Component | ComponentId): void {
		this.stream.detach(entityId, component);
	}

	/**
	 * Clears the recording stream and releases its pending payload references.
	 */
	public clear(): void {
		this.stream.clear();
	}

	/**
	 * Disposes the recording stream and frees its scratch storage.
	 */
	public dispose(): void {
		this.stream.dispose();
	}

	/**
	 * Disposes the command buffer through the disposable protocol.
	 */
	[Symbol.dispose](): void {
		this.dispose();
	}
}

/**
 * Records and applies structural changes on the authoritative registry.
 */
export class MainCommandBuffer extends CommandBuffer {
	/**
	 * @private
	 *
	 * Registry used to resolve world-local storage or component IDs.
	 */
	readonly #registry: Registry;
	/** @private Main-thread dispatcher, installed only in worlds with reactive systems. */
	#reactive?: ReactiveExecutor;

	/**
	 * Binds the command buffer to the registry that applies its changes.
	 *
	 * @param registry - Registry used to resolve world-local storage or component IDs.
	 */
	constructor(registry: Registry) {
		super();
		this.#registry = registry;
	}

	/**
	 * @internal
	 *
	 * Connects the world-local dispatcher after resources have initialized.
	 * Disconnecting before teardown prevents disposal from triggering callbacks.
	 */
	public setReactiveExecutor(executor?: ReactiveExecutor): void {
		this.#reactive = executor;
	}

	/**
	 * Coalesces recorded commands and applies their structural edits to the registry.
	 * Reactive callbacks can queue additional rounds before this call returns.
	 */
	public apply(): void {
		if (this.#reactive) {
			this.#reactive.apply(this.stream);
		} else {
			this.stream.flush(this.#registry);
		}
	}

	/**
	 * Adds commands received from a worker to this buffer.
	 *
	 * @param buffers - Packet and payload pages produced by the worker's drain.
	 */
	public ingest(buffers: readonly SharedArrayBuffer[]): void {
		this.stream.ingest(buffers, this.#registry);
	}
}

/**
 * Records worker-side commands for later application on the main world.
 */
export class WorkerCommandBuffer extends CommandBuffer {
	/**
	 * @private
	 *
	 * Component descriptors in the order used by this operation.
	 */
	readonly #components: ComponentRegistry;

	/**
	 * Binds the component registry used to encode command identifiers.
	 *
	 * @param components - Worker component registry mapped to main-world IDs.
	 */
	constructor(components: ComponentRegistry) {
		super();
		this.#components = components;
	}

	/**
	 * Encodes pending edits for the main world and clears this worker's command stream.
	 *
	 * @param reusePayloadPages - Whether payload storage can be reused after the main world has
	 *   consumed it.
	 * @returns The encoded command packet and its payload pages.
	 */
	public drain(reusePayloadPages = false): SharedArrayBuffer[] {
		const buffers = this.stream.encode(this.#components, reusePayloadPages);
		this.stream.clear();
		return buffers;
	}
}

/**
 * System parameter that supplies the command buffer for the executing world.
 */
export const EntityCommands: SharedParameter<EntityCommandBuffer> = Object.freeze({
	/**
	 * Allows command recording on the main thread and workers. The main registry applies the
	 * recorded edits.
	 */
	mainThreadOnly: false,
	/**
	 * Allows separately recorded command streams to run in the same stage.
	 *
	 * @param _other - Other declaration or value being compared.
	 * @returns False because structural changes are deferred to commit.
	 */
	conflictsWith(_other: unknown): boolean {
		return false;
	},
	/**
	 * Selects the command buffer owned by the executing world.
	 *
	 * @param world - World whose registry and services resolve this operation.
	 * @returns The main or worker command buffer for this invocation.
	 */
	resolve(world: WorldContext): EntityCommandBuffer {
		return world.commands;
	}
});
