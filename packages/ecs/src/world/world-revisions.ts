import { assert } from '@dark-star/misc';
import type { Registry } from '@dark-star/entities';

/**
 * @internal
 *
 * Header slots followed by one checkpoint per system in registration order.
 */
const RevisionSlot = {
	Write: 0,
	StageEntry: 1,
	Checkpoints: 2
} as const;

/**
 * @internal
 *
 * Assigns a new write revision before observers can acknowledge the previous one.
 * Worker replicas read the same values after the executor hands off work.
 */
export class WorldRevisions {
	/**
	 * Allocates the clock and system checkpoints for a main world.
	 *
	 * @param registry - Registry receiving write revisions.
	 * @param systemCount - Number of system checkpoint slots to reserve.
	 * @param shared - Whether workers access the backing memory.
	 * @returns The authoritative world revision state.
	 */
	public static allocate(registry: Registry, systemCount = 0, shared = false): WorldRevisions {
		const Buffer = shared ? SharedArrayBuffer : ArrayBuffer;
		const buffer = new Buffer((RevisionSlot.Checkpoints + systemCount) * Float64Array.BYTES_PER_ELEMENT);
		return new WorldRevisions(buffer, registry);
	}

	/**
	 * @private
	 *
	 * Contiguous revision state shared with the worker pool.
	 */
	readonly #state: Float64Array;
	/**
	 * @private
	 *
	 * Authoritative registry to update when main advances the sequence.
	 */
	readonly #registry?: Registry;

	/**
	 * Binds a world revision sequence or attaches a worker to the published buffer.
	 *
	 * @param buffer - Published revision state, or an inactive header for a standalone worker.
	 * @param registry - Main registry when this instance owns the sequence.
	 */
	constructor(
		buffer: ArrayBufferLike = new ArrayBuffer(RevisionSlot.Checkpoints * Float64Array.BYTES_PER_ELEMENT),
		registry?: Registry
	) {
		this.#registry = registry;
		this.#state = new Float64Array(buffer);
	}

	/**
	 * Backing buffer published during worker initialization.
	 */
	public get buffer(): ArrayBufferLike {
		return this.#state.buffer;
	}

	/**
	 * Revision assigned to writes in the current phase, or zero before activation.
	 */
	public get current(): number {
		return this.#state[RevisionSlot.Write];
	}

	/**
	 * Reads the last successful observation for a registered system.
	 *
	 * @param systemId - System registration index.
	 * @returns The acknowledged revision, or zero before the system's first observation.
	 */
	public checkpoint(systemId: number): number {
		return this.#state[RevisionSlot.Checkpoints + systemId];
	}

	/**
	 * Activates stamping when the main world first resolves a change filter.
	 */
	public enable(): void {
		if (!this.current) {
			this.#assign(1);
		}
	}

	/**
	 * Captures the visible revision and assigns the next one to the stage's writes.
	 *
	 * @returns The revision observed at stage entry, or zero before activation.
	 * @throws If the main world already has an open revision stage.
	 */
	public beginStage(): number {
		const observed = this.current;
		if (this.#registry && observed) {
			assert(!this.#state[RevisionSlot.StageEntry], 'A revision stage is already open');

			this.#state[RevisionSlot.StageEntry] = observed;
			this.#assign(observed + 1);
		}

		return observed;
	}

	/**
	 * Acknowledges successful consumers and clears the stage-entry revision.
	 *
	 * @param consumers - Registration indices to advance. Omit when the stage failed.
	 */
	public endStage(consumers?: readonly number[]): void {
		const observed = this.#state[RevisionSlot.StageEntry];
		if (this.#registry && observed) {
			if (consumers) {
				for (const systemId of consumers) {
					this.#state[RevisionSlot.Checkpoints + systemId] = observed;
				}
			}

			this.#state[RevisionSlot.StageEntry] = 0;
		}
	}

	/**
	 * Captures a revision for an independent consumer. Between stages, main assigns a
	 * fresh revision so writes after this observation can be detected on its next pass.
	 *
	 * @returns The revision visible when the observation began.
	 */
	public capture(): number {
		const observed = this.#state[RevisionSlot.StageEntry];
		if (observed) {
			return observed;
		}

		this.enable();
		const revision = this.current;
		this.#assign(revision + 1);
		return revision;
	}

	/**
	 * @private
	 *
	 * Publishes the next revision and gives the main registry its write stamp.
	 *
	 * @param revision - Next value of the ECS world's revision sequence.
	 */
	#assign(revision: number): void {
		if (this.#registry) {
			this.#state[RevisionSlot.Write] = revision;
			this.#registry.setWriteRevision(revision);
		}
	}
}
