import { assert } from '@dark-star/misc';
import type { Schema } from '@dark-star/schema';

import type { EventDescriptor } from './event';
import { EventStream } from './event-stream';
import type { EventLaneChange } from './event-stream';

/** @internal Shared row counts allocated by the main world. */
export type EventCountsBuffer = {
	buffer: SharedArrayBuffer;
	eventCount: number;
	producerCount: number;
};

const EventVersionSlot = {
	World: 0,
	FirstStream: 1
} as const;

/**
 * Selects the buffer and producer configuration of an event registry.
 */
export type EventRegistryOptions = {
	/**
	 * Whether event pages can be read from multiple threads.
	 */
	useSharedBuffer?: boolean;
	/**
	 * Identifies the event lane owned by this registry.
	 */
	producer?: number;
	/** @internal Published counts shared by the ECS workers. */
	sharedCounts?: EventCountsBuffer;
};

/**
 * A lane update labeled with its event's world-local registration ID.
 */
export type EventChange = EventLaneChange & { 
	/**
	 * Registration index of the descriptor whose lane changed.
	 */
	eventId: number };

/**
 * Owns registered event streams and coordinates publication of their producer lanes.
 */
export class EventRegistry implements Disposable {
	/** @internal Creates the publication buffer for the registered events. */
	public static allocateSharedCounts(eventCount: number, producerCount: number): EventCountsBuffer {
		const countBytes = eventCount * producerCount * Float64Array.BYTES_PER_ELEMENT;
		const versionBytes = (eventCount + EventVersionSlot.FirstStream) * Uint32Array.BYTES_PER_ELEMENT;
		return {
			buffer: new SharedArrayBuffer(countBytes + versionBytes),
			eventCount,
			producerCount
		};
	}

	readonly #sharedCounts?: {
		counts: Float64Array;
		versions: Uint32Array;
		seen: Uint32Array;
		producerCount: number;
	};
	#seenVersion = 0;

	/**
	 * @private
	 *
	 * Maps registered descriptors to their world-local event streams.
	 */
	readonly #streams = new Map<EventDescriptor<any>, EventStream<any>>();
	/**
	 * @private
	 *
	 * Event streams in the registration order used by synchronization packets.
	 */
	readonly #byId: EventStream<any>[] = [];
	/**
	 * @private
	 *
	 * Registration IDs with local lane changes awaiting a drain.
	 */
	readonly #changed = new Set<number>();
	/**
	 * @private
	 *
	 * Whether local event pages are backed by shared memory.
	 */
	readonly #useSharedBuffer: boolean;
	/**
	 * @private
	 *
	 * Identifier of the thread or lane publishing the change.
	 */
	readonly #producer: number;
	/**
	 * @private
	 *
	 * Worker lane updates queued for application and publication.
	 */
	#pending: EventChange[] | undefined;
	/**
	 * @private
	 *
	 * Flags a publication failure that prevents further event synchronization.
	 */
	#failed = false;

	/**
	 * Creates an event registry for the current producer.
	 *
	 * @param options - Shared buffer preference and producer ID for this world.
	 */
	constructor({ useSharedBuffer = false, producer = 0, sharedCounts }: EventRegistryOptions = {}) {
		this.#useSharedBuffer = useSharedBuffer;
		this.#producer = producer;

		if (sharedCounts) {
			const { buffer, eventCount, producerCount } = sharedCounts;
			const countLength = eventCount * producerCount;
			this.#sharedCounts = {
				counts: new Float64Array(buffer, 0, countLength),
				versions: new Uint32Array(buffer, countLength * Float64Array.BYTES_PER_ELEMENT),
				seen: new Uint32Array(eventCount),
				producerCount
			};
		}
	}

	/**
	 * Reports how many descriptors have registered streams.
	 *
	 * @returns The number of registered event descriptors.
	 */
	public get count(): number {
		return this.#byId.length;
	}

	/**
	 * Registers the descriptor and creates its world-local event stream.
	 *
	 * @typeParam T - Schema describing the fields of the stored data.
	 * @param descriptor - Event descriptor to register.
	 * @returns The registered stream.
	 */
	public register<T extends Schema>(descriptor: EventDescriptor<T>): EventStream<T> {
		const existing = this.get(descriptor);
		if (existing) {
			return existing;
		}

		const id = this.#byId.length;
		const onChanged = this.#useSharedBuffer ? () => this.#changed.add(id) : undefined;
		const stream = new EventStream(descriptor, this.#useSharedBuffer, this.#producer, onChanged);
		this.#streams.set(descriptor, stream);
		this.#byId.push(stream);

		return stream;
	}

	/**
	 * Resolves a descriptor to its writable event stream, registering a local stream on demand.
	 *
	 * @typeParam T - Schema describing the fields of the stored data.
	 * @param descriptor - Event descriptor to resolve.
	 * @returns The stream associated with the descriptor.
	 * @throws If a descriptor is missing from a shared event registry.
	 */
	public resolve<T extends Schema>(descriptor: EventDescriptor<T>): EventStream<T> {
		const stream = this.get(descriptor);
		if (stream) {
			return stream;
		}

		assert(!this.#useSharedBuffer, 'Register shared events with the world builder before use');

		return this.register(descriptor);
	}

	/**
	 * Looks up an event stream by descriptor without requiring registration.
	 *
	 * @typeParam T - Schema describing the fields of the stored data.
	 * @param descriptor - Event descriptor to look up.
	 * @returns The registered stream, or undefined when it is absent.
	 */
	public get<T extends Schema>(descriptor: EventDescriptor<T>): EventStream<T> | undefined {
		return this.#streams.get(descriptor) as EventStream<T> | undefined;
	}

	/**
	 * Checks for local or queued producer updates awaiting publication.
	 *
	 * @returns True when there are pending event changes.
	 */
	public hasPendingChanges(): boolean {
		assert(!this.#failed, 'A system stage failed before event publication');

		return this.#changed.size > 0 || this.#pending !== undefined;
	}

	/**
	 * Collects pending local lane changes and clears the local dirty set.
	 *
	 * @returns Updates to publish, or undefined when nothing changed.
	 */
	public drainChanges(): EventChange[] | undefined {
		if (this.#changed.size === 0) {
			return undefined;
		}

		const changes: EventChange[] = [];
		for (const eventId of this.#changed) {
			changes.push({ eventId, ...this.#byId[eventId].drainChanges() });
		}
		this.#changed.clear();

		return changes;
	}

	/**
	 * Queues lane changes received from worker output for the next publication.
	 *
	 * @param changes - Updates received from the worker, if any.
	 */
	public queueChanges(changes?: readonly EventChange[]): void {
		if (this.#failed || !changes?.length) {
			return;
		}

		const pending = this.#pending ??= [];
		for (const change of changes) {
			pending.push(change);
		}
	}

	/**
	 * Applies queued producer updates locally and collects all changes for worker publication.
	 *
	 * @returns The event changes for the sync payload, if any.
	 */
	public publishChanges(): EventChange[] | undefined {
		assert(!this.#failed, 'A system stage failed before event publication');

		this.queueChanges(this.drainChanges());
		const changes = this.#pending;
		this.#pending = undefined;

		if (changes) {
			this.applyChanges(changes);
		}

		return changes;
	}

	/** @internal Whether these changes require a worker message on their own. */
	public requiresWorkerSync(changes?: readonly EventChange[]): boolean {
		if (!changes?.length) {
			return false;
		}
		return !this.#sharedCounts || changes.some(({ pages }) => pages !== undefined);
	}

	/** @internal Publishes counts after workers have attached any new pages. */
	public publishSharedCounts(changes?: readonly EventChange[]): void {
		const shared = this.#sharedCounts;
		if (!shared || !changes?.length) {
			return;
		}
		assert(this.#producer === 0, 'Only the main world publishes shared event counts');

		const { counts, versions, producerCount } = shared;
		for (const { eventId, clear } of changes) {
			if (clear) {
				const start = eventId * producerCount;
				counts.fill(0, start, start + producerCount);
			}
		}

		for (const { eventId, producer, count } of changes) {
			counts[eventId * producerCount + producer] = count;
			versions[EventVersionSlot.FirstStream + eventId]++;
		}

		Atomics.add(versions, EventVersionSlot.World, 1);
	}

	/** @internal Refreshes worker-local counts before running a scheduled invocation. */
	public refreshSharedCounts(): void {
		const shared = this.#sharedCounts;
		if (!shared) {
			return;
		}

		const { counts, versions, seen, producerCount } = shared;
		const version = Atomics.load(versions, EventVersionSlot.World);
		if (version === this.#seenVersion) {
			return;
		}

		for (let eventId = 0; eventId < this.#byId.length; eventId++) {
			const streamVersion = versions[EventVersionSlot.FirstStream + eventId];
			if (streamVersion !== seen[eventId]) {
				this.#byId[eventId].refreshCounts(counts, eventId * producerCount, producerCount);
				seen[eventId] = streamVersion;
			}
		}
		this.#seenVersion = version;
	}

	/**
	 * Discards pending publication state after a failed run or synchronization.
	 */
	public abortPublication(): void {
		this.#failed = true;
		this.#changed.clear();
		this.#pending = undefined;
	}

	/**
	 * Makes published producer lane updates visible in this registry.
	 *
	 * @param changes - Event changes ordered by the publisher.
	 */
	public applyChanges(changes: readonly EventChange[]): void {
		let clears: Map<number, Set<number>> | undefined;
		for (const { eventId, producer, clear } of changes) {
			if (!clear) {
				continue;
			}

			clears ??= new Map();
			let producers = clears.get(eventId);
			if (!producers) {
				producers = new Set();
				clears.set(eventId, producers);
			}
			producers.add(producer);
		}

		if (clears) {
			for (const { eventId, producer } of changes) {
				const producers = clears.get(eventId);
				assert(!producers || producers.has(producer), 'Clear events in a separate stage from concurrent producers');
			}
			for (const eventId of clears.keys()) {
				this.#stream(eventId).resetCounts();
			}
		}

		for (const change of changes) {
			this.#stream(change.eventId).applyChange(change);
		}
	}

	/**
	 * Clears all event streams and pending publication state.
	 */
	public dispose(): void {
		for (const stream of this.#byId) {
			stream.dispose();
		}

		this.#streams.clear();
		this.#byId.length = 0;
		this.#changed.clear();
		this.#pending = undefined;
	}

	/**
	 * Releases the registry through the disposable protocol.
	 */
	public [Symbol.dispose](): void {
		this.dispose();
	}

	/**
	 * @private
	 *
	 * Resolves a stream by its numeric registration ID.
	 *
	 * @throws If the ID does not identify a registered stream.
	 * @param eventId - World-local event descriptor index.
	 * @returns The associated event stream.
	 */
	#stream(eventId: number): EventStream<any> {
		const stream = this.#byId[eventId];
		assert(stream, 'Event is not registered');

		return stream;
	}
}
