import type { ComponentId } from '@dark-star/entities';
import type { TableId, TableType } from '@dark-star/entities';

import type { EventChange, EventCountsBuffer } from '../../event/event-registry';
import type { ResourceDelta } from '../../resource/resource-store';
import type { JobQueueView } from '../../system/executors/parallel/job-queue';

/**
 * @internal
 *
 * Numeric system identifier shared by the main and worker registration order.
 */
export type SystemId = number;

/**
 * @internal
 *
 * Active slice of a query shard buffer assigned to a worker invocation.
 */
export type ShardBatchPayload = {
	/**
	 * IDs of the tables represented by the current match set or ranges.
	 */
	tableIds: Int32Array;
	/**
	 * Page ID for each shard within its owning table.
	 */
	pageIds: Int32Array;
	/**
	 * Inclusive row bound for each shard.
	 */
	rowStarts: Int32Array;
	/**
	 * Exclusive row bound for each shard.
	 */
	rowEnds: Int32Array;
	/**
	 * First index of the range, inclusive.
	 */
	start: number;
	/**
	 * Number of entries in the active range.
	 */
	count: number;
};

/**
 * @internal
 *
 * Shared stage queue passed to workers, using the same layout as the calling thread.
 */
export type JobQueuePayload = JobQueueView;

/**
 * @internal
 *
 * Component metadata required to recreate a column view over a published page.
 */
export type WorkerColumnLayout = {
	/**
	 * World-local ID of the component.
	 */
	componentId: ComponentId;
	/**
	 * Starting byte offset within the backing buffer.
	 */
	byteOffset: number;
	/**
	 * Optional registered ID of the data descriptor backing a relationship column.
	 */
	dataComponentId?: ComponentId;
};

/**
 * @internal
 *
 * Layout and identity of a table that workers need to mirror.
 */
export type TableCreatePayload = {
	/**
	 * Identifier assigned by the owning registry.
	 */
	id: TableId;
	/**
	 * Sorted component and pair IDs that comprise the table's component set.
	 */
	type: TableType;
	/**
	 * Component identifiers, descriptors, and byte offsets for the table page.
	 */
	columnLayout: readonly WorkerColumnLayout[];
	/**
	 * Maximum number of entities or records per page.
	 */
	pageCapacity: number;
	/**
	 * Byte size expected for a page of this table.
	 */
	pageBufferSize: number;
};

/**
 * @internal
 *
 * A new shared page and the table and page IDs used to attach it.
 */
export type TablePageCreatePayload = {
	/**
	 * ID of the table in the current registry.
	 */
	tableId: TableId;
	/**
	 * Page index within the owning table or stream.
	 */
	pageId: number;
	/**
	 * Backing memory for the data being read or written.
	 */
	buffer: ArrayBufferLike;
};

/**
 * @internal
 *
 * Storage metadata and accumulated event and resource changes published to a worker.
 */
export type WorkerSyncPayload = {
	/**
	 * New table layouts to install before attaching their pages.
	 */
	createdTables?: readonly TableCreatePayload[];
	/**
	 * New shared table pages grouped by their owning table IDs.
	 */
	createdTablePages?: readonly TablePageCreatePayload[];
	/**
	 * Buffers for newly allocated entity index pages.
	 */
	createdEntityIndexPages?: readonly ArrayBufferLike[];
	/**
	 * Changes emitted by resource instances for publication.
	 */
	resourceChanges?: readonly ResourceDelta[];
	/**
	 * Changes to event lanes awaiting application or publication.
	 */
	eventChanges?: readonly EventChange[];
};

/**
 * @internal
 *
 * Worker changes reported after execution or initialization.
 */
export type WorkerOutput = {
	/**
	 * Identifier of the thread or lane publishing the change.
	 */
	producer: number;
	/**
	 * Whether this worker has structural command records waiting to be drained.
	 */
	commandsPending: boolean;
	/**
	 * Changes to event lanes awaiting application or publication.
	 */
	eventChanges?: readonly EventChange[];
	/**
	 * Changes emitted by resource instances for publication.
	 */
	resourceChanges?: readonly ResourceDelta[];
};

/**
 * @internal
 *
 * Bootstrap and registration metadata required to initialize an ECS worker replica.
 */
export type WorkerInitPayload = {
	/**
	 * Main world's shared clock and system checkpoints in registration order.
	 */
	revisionBuffer: ArrayBufferLike;
	/** Shared schema-backed system state, when any system declares it. */
	systemStateBuffer?: ArrayBufferLike;
	/**
	 * URL of the bootstrap module shared by the main world and its workers.
	 */
	bootstrapPath: string;
	/**
	 * World-local component IDs in descriptor order.
	 */
	componentIds: readonly ComponentId[];
	/**
	 * Expected number of system descriptors in the worker's registration order.
	 */
	systemCount: number;
	/**
	 * Expected number of registered event descriptors.
	 */
	eventCount: number;
	/** Backing buffer for published event counts and versions. */
	sharedEventCounts?: EventCountsBuffer;
	/**
	 * Producer lane index assigned to this worker for event publication.
	 */
	eventProducer: number;
	/**
	 * Expected number of registered resource descriptors.
	 */
	resourceCount: number;
	/**
	 * Initial storage snapshot and event or resource state published by main.
	 */
	sync: WorkerSyncPayload;
};
