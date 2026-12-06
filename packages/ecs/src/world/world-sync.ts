import { assert } from '@dark-star/misc';
import { Entity, NIL_ID } from '@dark-star/entities';
import type { EntityIndexPage, Registry, Table, TablePage } from '@dark-star/entities';
import type { ThreadPool } from '@dark-star/threads';

import type { MainCommandBuffer } from '../commands/command-buffer';
import type { EventChange, EventRegistry } from '../event/event-registry';
import type { ResourceDelta, ResourceStore } from '../resource/resource-store';
import type { EcsWorkerApi } from '../threads/ecs-thread';
import type {
	TableCreatePayload,
	TablePageCreatePayload,
	WorkerColumnLayout,
	WorkerOutput,
	WorkerSyncPayload
} from '../worker/protocol/payloads';

import type { World } from './world';

/**
 * Coordinates deferred command commits and publication of world changes.
 */
export interface WorldSync extends Disposable {
	/**
	 * Checks for changes that the world still needs to apply or publish.
	 *
	 * @returns True when a commit is needed.
	 */
	hasPendingChanges(): boolean;
	/**
	 * Applies queued structural commands and publishes pending changes where applicable.
	 *
	 * @param drainWorkerCommands - Whether to collect pending worker commands before committing.
	 * @returns Completion of the commit, including a change flag where provided by the
	 *   synchronizer.
	 */
	commit(drainWorkerCommands?: boolean): Promise<boolean | void> | boolean | void;
	/**
	 * Releases synchronization resources.
	 */
	dispose(): void;
}

/**
 * @internal
 *
 * Applies commands and drains resource changes for a world confined to the calling thread.
 */
export class LocalWorldSync implements WorldSync {
	/**
	 * @private
	 *
	 * Main-world command buffer applied at local commit boundaries.
	 */
	#commands: MainCommandBuffer;

	/**
	 * @private
	 *
	 * Resource descriptors or instances registered with this world.
	 */
	readonly #resources: ResourceStore;
	/**
	 * @private
	 *
	 * Whether the local synchronizer has stopped accepting commits.
	 */
	#closed = false;

	/**
	 * Binds local command and resource synchronization to a world.
	 *
	 * @param world - World owning the command buffer.
	 * @param resources - Resource store whose pending changes are drained at commit.
	 */
	constructor(world: World, resources: ResourceStore) {
		this.#commands = world.commands;
		this.#resources = resources;
	}

	/**
	 * Checks whether local commands or resource changes await a commit.
	 *
	 * @returns True if there is pending local work.
	 */
	public hasPendingChanges(): boolean {
		assert(!this.#closed, 'World synchronization is unavailable');

		return this.#commands.length > 0 || this.#resources.hasPendingChanges();
	}

	/**
	 * Applies local structural commands and drains resource changes.
	 */
	public commit(): void {
		assert(!this.#closed, 'World synchronization is unavailable');

		this.#commands.apply();
		this.#resources.drainChanges();
	}

	/**
	 * Closes local synchronization after a failure or shutdown.
	 */
	public abort(): void {
		this.#closed = true;
	}

	/**
	 * Closes the local synchronizer.
	 */
	public dispose(): void {
		this.abort();
	}

	/**
	 * Closes the synchronizer through the disposable protocol.
	 */
	[Symbol.dispose](): void {
		this.dispose();
	}
}

/**
 * @internal
 *
 * Coordinates authoritative commits and worker publication in a multi-threaded world.
 */
export class PooledWorldSync implements WorldSync {
	/**
	 * @private
	 *
	 * Registry used to resolve world-local storage or component IDs.
	 */
	#registry: Registry;

	/**
	 * @private
	 *
	 * Main-world command stream receiving both local and worker-produced edits.
	 */
	#commands: MainCommandBuffer;
	/**
	 * @private
	 *
	 * ECS workers receiving publication and command drain requests.
	 */
	#threadPool: ThreadPool<EcsWorkerApi> | null;
	/**
	 * @private
	 *
	 * Table metadata accumulated since the last storage publication.
	 */
	#createdTables: TableCreatePayload[] = [];
	/**
	 * @private
	 *
	 * New table buffers awaiting publication to worker replicas.
	 */
	#createdTablePages: TablePageCreatePayload[] = [];
	/**
	 * @private
	 *
	 * New backing buffers awaiting attachment to worker entity indices.
	 */
	#createdEntityIndexPages: ArrayBufferLike[] = [];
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
	readonly #events: EventRegistry;
	/**
	 * @private
	 *
	 * Whether a synchronization failure has disabled future work.
	 */
	#failed = false;
	/**
	 * @private
	 *
	 * Whether shutdown has started and rejects new synchronization work.
	 */
	#closing = false;
	/**
	 * @private
	 *
	 * Active flush promise or a guard set while starting a synchronous flush.
	 */
	#synchronization?: true | Promise<boolean>;
	/**
	 * @private
	 *
	 * Whether at least one worker reports deferred commands awaiting ingestion.
	 */
	#workerCommandsPending = false;
	/**
	 * @private
	 *
	 * Worker resource deltas with producer IDs retained for ordered publication.
	 */
	#workerResourceChanges?: (ResourceDelta & { producer: number })[];
	/**
	 * @private
	 *
	 * Registry observer that forwards table creation to the synchronizer.
	 *
	 * @param table - Newly registered table.
	 */
	#onTableCreated: (table: Table) => void;
	/**
	 * @private
	 *
	 * Registry observer that forwards storage page creation.
	 *
	 * @param payload - Owning table ID and storage page.
	 */
	#onTablePageCreated: (payload: [number, TablePage]) => void;
	/**
	 * @private
	 *
	 * Registry observer that forwards entity index page creation.
	 *
	 * @param page - Newly allocated index page.
	 */
	#onEntityIndexPageCreated: (page: EntityIndexPage) => void;

	/**
	 * Binds synchronization to world services and subscribes to new storage metadata.
	 *
	 * @param world - World owning commands, events, registry, and ECS workers.
	 * @param resources - Resource store used for change hooks.
	 */
	constructor(world: World, resources: ResourceStore) {
		this.#registry = world.registry;
		this.#commands = world.commands;
		this.#threadPool = world.threads.ecs;
		this.#resources = resources;
		this.#events = world.events;

		this.#onTableCreated = this.#handleTableCreated.bind(this);
		this.#onTablePageCreated = this.#handleTablePageCreated.bind(this);
		this.#onEntityIndexPageCreated = this.#handleEntityIndexPageCreated.bind(this);

		this.#collectExistingStorage();
		this.#registry.onTableCreated.subscribe(this.#onTableCreated);
		this.#registry.onTablePageCreated.subscribe(this.#onTablePageCreated);
		this.#registry.onEntityIndexPageCreated.subscribe(this.#onEntityIndexPageCreated);
	}

	/**
	 * Checks for local commands, worker commands, or unreported changes.
	 *
	 * @returns True when the world has changes to apply or publish.
	 */
	public hasPendingChanges(): boolean {
		assert(!this.#failed, 'Worker synchronization failed');
		assert(!this.#closing, 'Worker synchronization is closed');
		assert(!this.#threadPool?.isTerminated, 'ECS worker pool has stopped');

		return this.#commands.length > 0 || this.#workerCommandsPending || this.#hasPendingPublication();
	}

	/**
	 * Reports whether a worker announced uncommitted commands.
	 *
	 * @returns True if a worker command drain is pending.
	 */
	public get hasPendingWorkerCommands(): boolean {
		return this.#workerCommandsPending;
	}

	/**
	 * @internal
	 *
	 * Gives exclusive main-world work a barrier for an already active publication.
	 *
	 * @returns The active synchronization promise, if any.
	 */
	public get pendingCommit(): Promise<boolean> | undefined {
		const synchronization = this.#synchronization;

		return synchronization === true ? undefined : synchronization;
	}

	/**
	 * Collects the change hints and deltas reported after worker execution.
	 *
	 * @param output - Worker output received from a completed invocation, if any.
	 */
	public queueWorkerOutput(output: WorkerOutput | undefined): void {
		if (!output) {
			return;
		}

		this.#workerCommandsPending ||= output.commandsPending;
		this.#events.queueChanges(output.eventChanges);
		if (output.resourceChanges) {
			const pending = this.#workerResourceChanges ??= [];
			for (const change of output.resourceChanges) {
				pending.push({ id: change.id, delta: change.delta, producer: output.producer });
			}
		}
	}

	/**
	 * @private
	 *
	 * Checks whether storage, event, or resource changes await worker publication.
	 *
	 * @returns True when publication is needed.
	 */
	#hasPendingPublication(): boolean {
		if (this.#workerResourceChanges || this.#events.hasPendingChanges() || this.#hasStorageChanges()) {
			return true;
		}

		try {
			return this.#resources.hasPendingChanges();
		} catch (error) {
			this.#failed = true;
			throw error;
		}
	}

	/**
	 * Publishes pending storage, event, and resource changes at a stage boundary.
	 *
	 * @returns A promise for publication, or undefined when there are no changes to send.
	 */
	public publish(): Promise<boolean> | undefined {
		return this.#synchronize(false);
	}

	/**
	 * Applies structural commands and publishes resulting changes.
	 *
	 * @param drainWorkerCommands - Whether to ask workers for their recorded command packets.
	 * @returns A promise reporting whether commands were applied or storage metadata changed.
	 */
	public async commit(drainWorkerCommands = true): Promise<boolean> {
		return this.#synchronize(true, drainWorkerCommands);
	}

	/**
	 * @private
	 *
	 * Starts a synchronization that applies structural commands.
	 *
	 * @param applyCommands - True to commit structural edits.
	 * @param drainWorkerCommands - Whether to collect worker commands before applying edits.
	 * @returns A promise for the commit's change flag.
	 */
	#synchronize(applyCommands: true, drainWorkerCommands: boolean): Promise<boolean>;
	/**
	 * @private
	 *
	 * Starts publication when there are pending changes.
	 *
	 * @param applyCommands - False to publish without applying structural edits.
	 * @returns A promise for publication, or undefined when there is no work.
	 */
	#synchronize(applyCommands: false): Promise<boolean> | undefined;
	/**
	 * @private
	 *
	 * Validates synchronization state and starts the requested flush.
	 *
	 * @throws If synchronization is closed, failed, or already in progress.
	 * @param applyCommands - Whether to apply recorded structural edits.
	 * @param drainWorkerCommands - Whether to collect commands from workers first.
	 * @returns A promise for the flush, or undefined for an empty publication.
	 */
	#synchronize(applyCommands: boolean, drainWorkerCommands = false): Promise<boolean> | undefined {
		assert(!this.#failed, 'Worker synchronization failed');
		assert(!this.#closing, 'Worker synchronization is closed');
		assert(!this.#threadPool?.isTerminated, 'ECS worker pool has stopped');
		assert(!this.#synchronization, 'Worker synchronization is already in progress');

		if (applyCommands || this.#hasPendingPublication()) {
			this.#synchronization = true;
			this.#synchronization = this.#flush(applyCommands, drainWorkerCommands).finally(this.#finishSynchronization);
			return this.#synchronization;
		}
	}

	/**
	 * @private
	 *
	 * Clears the in-flight synchronization reference when the flush settles.
	 */
	readonly #finishSynchronization = (): void => {
		this.#synchronization = undefined;
	};

	/**
	 * @private
	 *
	 * Drains worker commands if selected, applies structural edits, and publishes pending changes.
	 *
	 * @param applyCommands - Whether to apply queued entity commands.
	 * @param drainWorkerCommands - Whether to request worker command packets for this flush.
	 * @returns A promise reporting whether commands or storage changes were present.
	 */
	async #flush(applyCommands: boolean, drainWorkerCommands: boolean): Promise<boolean> {
		const pool = this.#threadPool;
		const commands = this.#commands;

		if (pool && drainWorkerCommands) {
			try {
				// Commits run in sequence, and ingest copies the values before another drain can reuse these pages.
				const responses = (await pool.all('drainCommands', [true])) as (SharedArrayBuffer[] | undefined)[];
				for (const buffers of responses) {
					if (buffers && buffers.length > 0) {
						commands.ingest(buffers);
					}
				}
				this.#workerCommandsPending = false;
			} catch (error) {
				this.#failed = true;
				throw error;
			}
		}

		const hadCommands = applyCommands && commands.length > 0;
		if (applyCommands) {
			commands.apply();
		}

		const hasStorageChanges = this.#hasStorageChanges();
		try {
			const resourceChanges = this.#takeResourceChanges();
			const eventChanges = this.#events.publishChanges();

			if (pool && (this.#hasStorageChanges() || resourceChanges || this.#events.requiresWorkerSync(eventChanges))) {
				await pool.all('sync', [this.takePayload(resourceChanges, eventChanges)]);
			}
			this.#events.publishSharedCounts(eventChanges);
		} catch (error) {
			this.#failed = true;
			throw error;
		}

		return hadCommands || hasStorageChanges;
	}

	/**
	 * @private
	 *
	 * Drains main-world deltas and applies queued worker deltas in producer order.
	 *
	 * @returns The resource changes to publish, or undefined when none exist.
	 */
	#takeResourceChanges(): ResourceDelta[] | undefined {
		const local = this.#resources.drainChanges();
		const workers = this.#workerResourceChanges;
		if (!workers) {
			return local;
		}

		this.#workerResourceChanges = undefined;
		workers.sort((left, right) => left.producer - right.producer);
		this.#resources.applyChanges(workers);

		return local ? local.concat(workers) : workers;
	}

	/**
	 * Latches a synchronization failure and discards queued publication state.
	 */
	public abort(): void {
		this.#failed = true;
		this.#workerResourceChanges = undefined;
		this.#events.abortPublication();
	}

	/**
	 * Closes the synchronizer to new work and waits for any active flush.
	 *
	 * @returns A promise when a flush was in progress, or undefined when idle.
	 */
	public close(): Promise<void> | undefined {
		this.#closing = true;
		const synchronization = this.#synchronization;
		if (synchronization && synchronization !== true) {
			return synchronization.then(() => {}, () => {});
		}
	}

	/**
	 * Unsubscribes storage observers and drops pending metadata.
	 */
	public dispose(): void {
		this.#closing = true;
		this.#workerResourceChanges = undefined;
		this.#registry.onTableCreated.unsubscribe(this.#onTableCreated);
		this.#registry.onTablePageCreated.unsubscribe(this.#onTablePageCreated);
		this.#registry.onEntityIndexPageCreated.unsubscribe(this.#onEntityIndexPageCreated);

		this.#createdTables.length = 0;
		this.#createdTablePages.length = 0;
		this.#createdEntityIndexPages.length = 0;
	}

	/**
	 * Releases synchronization state through the disposable protocol.
	 */
	[Symbol.dispose](): void {
		this.dispose();
	}

	/**
	 * Drains accumulated metadata into one worker sync packet.
	 *
	 * @param resourceChanges - Resource deltas to include.
	 * @param eventChanges - Event lane updates to include.
	 * @returns The packet to publish to workers.
	 */
	public takePayload(resourceChanges?: readonly ResourceDelta[], eventChanges?: readonly EventChange[]): WorkerSyncPayload {
		const payload: WorkerSyncPayload = {};

		if (this.#createdTables.length > 0) {
			payload.createdTables = this.#createdTables;
			this.#createdTables = [];
		}

		if (this.#createdTablePages.length > 0) {
			payload.createdTablePages = this.#createdTablePages;
			this.#createdTablePages = [];
		}

		if (this.#createdEntityIndexPages.length > 0) {
			payload.createdEntityIndexPages = this.#createdEntityIndexPages;
			this.#createdEntityIndexPages = [];
		}

		if (resourceChanges) {
			payload.resourceChanges = resourceChanges;
		}
		if (eventChanges) {
			payload.eventChanges = eventChanges;
		}

		return payload;
	}

	/**
	 * @private
	 *
	 * Checks for tables or index pages created since the previous publication.
	 *
	 * @returns True when storage metadata needs to be sent to workers.
	 */
	#hasStorageChanges(): boolean {
		return this.#createdTables.length > 0 || this.#createdTablePages.length > 0 ||
			this.#createdEntityIndexPages.length > 0;
	}

	/**
	 * @private
	 *
	 * Records current storage metadata for the initial worker snapshot.
	 */
	#collectExistingStorage(): void {
		const entityId = this.#registry.getComponentId(Entity);
		const tables = this.#registry.getTablesForComponent(entityId);
		assert(tables, 'Entity component is not indexed');

		for (const id of tables.keys()) {
			const table = this.#registry.getTable(id);
			assert(table, 'Entity table is not registered');

			this.#handleTableCreated(table);
			for (const page of table.pages) {
				this.#handleTablePageCreated([id, page]);
			}
		}

		this.#registry.forEachEntityIndexPage(this.#onEntityIndexPageCreated);
	}

	/**
	 * @private
	 *
	 * Converts a new table's layout into metadata workers can reconstruct.
	 *
	 * @param table - Authoritative table to describe.
	 */
	#handleTableCreated(table: Table): void {
		const columnLayout: WorkerColumnLayout[] = new Array(table.columnLayout.length);
		for (let i = 0; i < table.columnLayout.length; i++) {
			const entry = table.columnLayout[i];
			const dataComponentId = this.#registry.getComponentId(entry.component);
			columnLayout[i] = {
				componentId: entry.componentId,
				byteOffset: entry.byteOffset,
				dataComponentId: dataComponentId !== NIL_ID ? dataComponentId : undefined
			};
		}

		this.#createdTables.push({
			id: table.id,
			type: table.type,
			columnLayout,
			pageCapacity: table.pageCapacity,
			pageBufferSize: table.pageBufferSize
		});
	}

	/**
	 * @private
	 *
	 * Queues a created table page for worker publication.
	 *
	 * @param payload - Owning table ID and the created page.
	 */
	#handleTablePageCreated(payload: [number, TablePage]): void {
		this.#createdTablePages.push({
			tableId: payload[0],
			pageId: payload[1].id,
			buffer: payload[1].buffer
		});
	}

	/**
	 * @private
	 *
	 * Queues a created entity index page for worker publication.
	 *
	 * @param page - New index page whose buffer is shared with workers.
	 */
	#handleEntityIndexPageCreated(page: EntityIndexPage): void {
		this.#createdEntityIndexPages.push(page.buffer);
	}
}
