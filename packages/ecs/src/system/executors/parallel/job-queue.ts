import { assert } from '@dark-star/misc';

/**
 * @internal
 * Positions of atomic counters in the shared queue header.
 *
 * `Epoch` identifies a publication. `JobHead` is incremented on each claim. `JobCount`
 * bounds the published jobs. `DoneCount` counts workers that have finished draining the
 * publication. `StateFlags` carries the abort bit.
 */
export const JobQueueControlIndex = {
	Epoch: 0,
	JobHead: 1,
	JobCount: 2,
	DoneCount: 3,
	StateFlags: 4
} as const;

/**
 * @internal
 * Bit flags checked by queue consumers before claiming a job.
 */
export const JobQueueStateFlags = {
	Abort: 1
} as const;

/**
 * @internal
 * Marks a job that runs the entire system using its ordinary parameters.
 */
export const WHOLE_SYSTEM_JOB = 0;
/**
 * @internal
 * Marks a resource job that stores its collection index in {@link JobQueueView.pageIds}.
 */
export const RESOURCE_PARTITION_JOB = -1;

/**
 * @internal
 * Shared columns that encode jobs and their entries for one stage.
 *
 * @remarks
 * A job contains a contiguous range of entries starting at zero or at the previous job's end.
 * A query job holds whole pages. A whole-system or resource job holds a single entry
 * marked by {@link WHOLE_SYSTEM_JOB} or {@link RESOURCE_PARTITION_JOB}.
 */
export type JobQueueView = {
	/**
	 * Atomic header containing epoch, claim head, count, and completion flags.
	 */
	control: Int32Array;
	/**
	 * Registered system ID for each published job.
	 */
	systemIds: Int32Array;
	/**
	 * Exclusive end index in the entry columns for each published job.
	 */
	jobEnds: Int32Array;
	/**
	 * Table ID or job marker for each packed entry.
	 */
	tableIds: Int32Array;
	/**
	 * Page ID for a query entry or partition index for a resource job.
	 */
	pageIds: Int32Array;
};

/**
 * @internal
 *
 * Initial number of entries reserved by the shared queue.
 */
const DEFAULT_CAPACITY: number = 64;

/**
 * @internal
 *
 * Allocates a shared integer column for queue state or job descriptors.
 *
 * @param length - Number of integer entries to allocate.
 * @returns A shared Int32Array.
 */
const allocateInt32 = (length: number): Int32Array => {
	assert(typeof SharedArrayBuffer === 'function', 'SharedArrayBuffer is required for job queue');
	return new Int32Array(new SharedArrayBuffer(length * Int32Array.BYTES_PER_ELEMENT));
};

/**
 * @internal
 * Reusable shared storage for publishing a stage to main and the worker pool.
 *
 * @remarks
 * Main writes job columns before publishing an epoch. Consumers claim indices with
 * atomics and read their job data from the shared columns. Refill or grow the columns
 * after all consumers of the previous publication have settled.
 */
export class JobQueue {
	/**
	 * Shared atomic header used to publish and claim jobs.
	 */
	public control: Int32Array;
	/**
	 * Shared integer column identifying each job's registered system.
	 */
	public systemIds: Int32Array;
	/**
	 * Shared column of exclusive entry end indices by job.
	 */
	public jobEnds: Int32Array;
	/**
	 * Shared column of table IDs or job markers by entry.
	 */
	public tableIds: Int32Array;
	/**
	 * Shared column of page IDs or resource partition indices.
	 */
	public pageIds: Int32Array;
	/**
	 * Number of rows or entries the storage can hold.
	 */
	public capacity: number;
	/**
	 * @private
	 *
	 * Cached object exposing the current shared header and job columns.
	 */
	#view: JobQueueView;

	/**
	 * Allocates the shared header and job columns.
	 *
	 * @param initialCapacity - Number of entries to reserve. Zero uses the default.
	 */
	constructor(initialCapacity: number = 0) {
		const capacity = Math.max(0, Math.floor(initialCapacity));
		const resolved = capacity > 0 ? capacity : DEFAULT_CAPACITY;
		this.capacity = resolved;
		this.control = allocateInt32(5);
		this.systemIds = allocateInt32(resolved);
		this.jobEnds = allocateInt32(resolved);
		this.tableIds = allocateInt32(resolved);
		this.pageIds = allocateInt32(resolved);
		this.#view = {
			control: this.control,
			systemIds: this.systemIds,
			jobEnds: this.jobEnds,
			tableIds: this.tableIds,
			pageIds: this.pageIds
		};
	}

	/**
	 * Shared header and columns for job encoding and worker dispatch.
	 *
	 * @returns The shared control header and job columns for the current queue capacity.
	 */
	public get view(): JobQueueView {
		return this.#view;
	}

	/**
	 * Ensures capacity before filling a new publication, preserving existing column data.
	 *
	 * @param minCapacity - Minimum entries needed for the upcoming publication.
	 */
	public ensureCapacity(minCapacity: number): void {
		if (minCapacity <= this.capacity) {
			return;
		}

		const next = Math.max(DEFAULT_CAPACITY, this.capacity * 2, minCapacity);
		const nextSystemIds = allocateInt32(next);
		const nextJobEnds = allocateInt32(next);
		const nextTableIds = allocateInt32(next);
		const nextPageIds = allocateInt32(next);

		nextSystemIds.set(this.systemIds.subarray(0, this.capacity));
		nextJobEnds.set(this.jobEnds.subarray(0, this.capacity));
		nextTableIds.set(this.tableIds.subarray(0, this.capacity));
		nextPageIds.set(this.pageIds.subarray(0, this.capacity));

		this.systemIds = nextSystemIds;
		this.jobEnds = nextJobEnds;
		this.tableIds = nextTableIds;
		this.pageIds = nextPageIds;
		this.capacity = next;
		this.#view.systemIds = nextSystemIds;
		this.#view.jobEnds = nextJobEnds;
		this.#view.tableIds = nextTableIds;
		this.#view.pageIds = nextPageIds;
	}

	/**
	 * Resets claim and completion counters and makes the filled columns visible to consumers.
	 *
	 * @param jobCount - Number of jobs available to claim.
	 * @returns The epoch consumers must observe before claiming work.
	 */
	public publish(jobCount: number): number {
		const control = this.control;

		Atomics.store(control, JobQueueControlIndex.JobCount, jobCount);
		Atomics.store(control, JobQueueControlIndex.JobHead, 0);
		Atomics.store(control, JobQueueControlIndex.DoneCount, 0);
		Atomics.store(control, JobQueueControlIndex.StateFlags, 0);

		const epoch = Atomics.add(control, JobQueueControlIndex.Epoch, 1) + 1;
		Atomics.notify(control, JobQueueControlIndex.Epoch);

		return epoch;
	}

	/**
	 * Signals consumers to stop claiming work at their next abort check.
	 * Callbacks that already started may finish.
	 */
	public abort(): void {
		const control = this.control;
		Atomics.or(control, JobQueueControlIndex.StateFlags, JobQueueStateFlags.Abort);
		Atomics.notify(control, JobQueueControlIndex.Epoch);
	}
}
