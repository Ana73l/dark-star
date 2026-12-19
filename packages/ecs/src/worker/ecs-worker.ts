import { assert } from '@dark-star/misc';
import { expose } from '@dark-star/threads';

import type { JobQueuePayload, ShardBatchPayload, WorkerInitPayload, WorkerOutput, WorkerSyncPayload } from './protocol/payloads';
import type { WorkerWorld } from './worker-world';

/**
 * @internal
 *
 * Installs new table layouts, table pages, and entity index pages in the worker replica.
 *
 * @param world - World whose registry and services resolve this operation.
 * @param payload - Storage metadata and backing page buffers published by main.
 */
const applyStorageChanges = (world: WorkerWorld, payload: WorkerSyncPayload): void => {
	const tables = payload.createdTables;
	if (tables) {
		for (const table of tables) {
			world.tables.createTable(table);
		}
	}

	const tablePages = payload.createdTablePages;
	if (tablePages) {
		for (const page of tablePages) {
			world.tables.createPage(page);
		}
	}

	const entityPages = payload.createdEntityIndexPages;
	if (entityPages) {
		for (const page of entityPages) {
			world.registry.createEntityIndexPage(page);
		}
	}
};

/**
 * @internal
 *
 * Creates the RPC API and owns its worker-world reference.
 *
 * @returns The handlers exposed to the main world.
 */
function createWorkerApi() {
	let world: WorkerWorld | undefined;
	let producer: number;

	/**
	 * @internal
	 *
	 * Gets the initialized worker world backing the RPC handlers.
	 *
	 * @throws If initialization has not completed or the world has been disposed.
	 * @returns The live worker world.
	 */
	function getWorld(): WorkerWorld {
		assert(world, 'Worker world is not initialized');

		return world;
	}

	/**
	 * @internal
	 *
	 * Collects worker output after an invocation for main-world publication.
	 *
	 * @param worker - Worker world supplying command status, event lanes, and resource deltas.
	 * @returns Pending output, or undefined when no changes need reporting.
	 */
	function collectOutput(worker: WorkerWorld): WorkerOutput | undefined {
		const eventChanges = worker.events.drainChanges();
		const resourceChanges = worker.drainResourceChanges();
		const commandsPending = worker.commands.length > 0;
		if (commandsPending || eventChanges || resourceChanges) {
			return { producer, commandsPending, eventChanges, resourceChanges };
		}
	}

	return {
		/**
		 * @internal
		 *
		 * Loads the shared bootstrap and applies the authoritative registrations and storage snapshot.
		 *
		 * @param payload - Bootstrap URL, registration IDs, producer ID, and initial state from main.
		 * @returns A promise for the initial pending output, if any.
		 */
		init: async (payload: WorkerInitPayload): Promise<WorkerOutput | undefined> => {
			const module = await import(/* @vite-ignore */ payload.bootstrapPath);
			const exported = module?.default;
			const bootstrap = typeof exported === 'function' ? exported : exported?.default ?? exported;
			const result = typeof bootstrap === 'function' ? await bootstrap() : bootstrap;
			assert(
				typeof bootstrap === 'function' || typeof result?.build === 'function',
				'Worker bootstrap default export must be a builder or a factory'
			);

			world = typeof result?.build === 'function' ? await result.build() : result;
			const worker = getWorld();

			worker.syncComponentIds(payload.componentIds);
			worker.initializePageChanges(payload.revisionBuffer);
			worker.assertOrderCounts(payload.systemCount, payload.eventCount, payload.resourceCount);
			applyStorageChanges(worker, payload.sync);
			producer = payload.eventProducer;
			worker.initializeEvents(producer, payload.sync.eventChanges, payload.sharedEventCounts);
			worker.initializeResources(payload.sync.resourceChanges, payload.systemStateBuffer);

			return collectOutput(worker);
		},
		/**
		 * @internal
		 *
		 * Applies a synchronization packet to the worker replica.
		 *
		 * @param payload - Storage, event, and resource deltas published by main.
		 */
		sync(payload: WorkerSyncPayload): void {
			const worker = getWorld();
			worker.events.refreshSharedCounts();
			applyStorageChanges(worker, payload);

			if (payload.eventChanges) {
				worker.events.applyChanges(payload.eventChanges);
			}

			if (payload.resourceChanges) {
				worker.applyResourceChanges(payload.resourceChanges, producer);
			}
		},
		/**
		 * @internal
		 *
		 * Runs a registered worker system with its ordinary parameters.
		 *
		 * @param systemId - Identifier assigned to the system by registration order.
		 * @returns A promise for any output produced by the system.
		 */
		async runSystem(systemId: number) {
			const worker = getWorld();
			await worker.executor.runSystem(systemId);
			return collectOutput(worker);
		},
		/**
		 * @internal
		 *
		 * Invokes a system over the supplied query shard.
		 *
		 * @param systemId - Identifier assigned to the system by registration order.
		 * @param batch - Page and row ranges assigned to the worker.
		 * @returns A promise for any output produced by the shard.
		 */
		async runSystemBatch(systemId: number, batch: ShardBatchPayload) {
			const worker = getWorld();
			await worker.executor.runSystemBatch(systemId, batch);
			return collectOutput(worker);
		},
		/**
		 * @internal
		 *
		 * Claims and executes work from one shared queue publication.
		 *
		 * @param payload - Shared job columns and atomic queue state.
		 * @param epoch - Publication version selected by the main executor.
		 * @returns A promise for any output produced while draining the queue.
		 */
		async runJobQueue(payload: JobQueuePayload, epoch: number) {
			const worker = getWorld();
			await worker.executor.runJobQueue(payload, epoch);
			return collectOutput(worker);
		},
		/**
		 * @internal
		 *
		 * Encodes and clears deferred worker commands for main-world commit.
		 *
		 * @param reusePayloadPages - Whether to reuse payload pages once the receiver has consumed
		 *   their contents.
		 * @returns The command packet and its payload buffers.
		 */
		drainCommands: (reusePayloadPages = false) => getWorld().commands.drain(reusePayloadPages),
		/**
		 * @internal
		 *
		 * Drops and disposes the current worker world.
		 */
		dispose(): void {
			const worker = world;
			world = undefined;

			worker?.dispose();
		}
	};
}

export default expose(createWorkerApi());
