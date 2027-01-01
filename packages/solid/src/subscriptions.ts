import { batch, createSignal, onCleanup } from 'solid-js';
import type { Accessor } from 'solid-js';

import type { EntityId, World } from '@dark-star/ecs';

/**
 * @internal
 *
 * One signal per observed descriptor and entity. Solid owns the consumers,
 * while the provider owns the sampling callback until the last consumer leaves.
 */
interface Subscription<T> {
	readonly value: Accessor<T>;
	readonly refresh: () => void;
	users: number;
}

/**
 * @internal
 *
 * Connects a Solid subtree to one world's main-thread publication boundary.
 * Sharing a reader lets sibling controls select different fields from the same
 * snapshot without looking up the entity again or keeping live storage views.
 */
export class WorldSubscriptions {
	/** World supplied by the nearest provider. Its lifetime belongs to the application. */
	public readonly world: World;

	/**
	 * @private
	 *
	 * Active readers indexed by descriptor identity and the full, generation-bearing ID.
	 * Query readers use the nil ID because their values describe the entire world.
	 */
	readonly #readers = new Map<object, Map<EntityId, Subscription<unknown>>>();
	/**
	 * @private
	 *
	 * A presence check and a count each need a signal separate from the
	 * component snapshot or ID list associated with the same descriptor.
	 */
	readonly #derived = new WeakMap<object, object>();
	/**
	 * @private
	 *
	 * Flat collection for sampling only mounted readers at the end of a tick.
	 */
	readonly #active = new Set<() => void>();
	/**
	 * @private
	 *
	 * Allows new readers created by a selection change to see the same commit
	 * while Solid flushes the batch and the tick promise is still in flight.
	 */
	#publishing = false;
	/**
	 * @private
	 *
	 * Prevents a surviving component from reconnecting to a closed world.
	 */
	#closed = false;

	/**
	 * Attaches one listener for the entire provider. Unmounting releases both
	 * registrations without shutting down a world shared with the game loop.
	 *
	 * @param world - Built simulation whose snapshots feed this subtree.
	 */
	constructor(world: World) {
		this.world = world;
		const stop = world.onAfterTick(this.#publish);
		const cancel = world.onDispose(this.#close);

		onCleanup(() => {
			stop();
			cancel();
			this.#close();
		});
	}

	/**
	 * Returns a stable subscription key for a presence check or a query count.
	 *
	 * @param descriptor - Component, tag or membership query being observed.
	 * @returns A provider-local key shared by readers of the derived value.
	 */
	public derivedKey(descriptor: object): object {
		let key = this.#derived.get(descriptor);
		if (!key) {
			key = {};
			this.#derived.set(descriptor, key);
		}

		return key;
	}

	/**
	 * Acquires a reader for the current Solid owner. A new subscription samples
	 * immediately at idle or waits for publication when workers may be writing.
	 *
	 * @typeParam T - Immutable snapshot exposed to consumers.
	 * @param key - Descriptor or derived key identifying the kind of read.
	 * @param id - Full entity ID, or the nil ID for a query.
	 * @param initial - Value to return until a safe first read.
	 * @param prepare - Creates the sampler once for all matching subscriptions.
	 * @returns An accessor valid for the lifetime of the calling owner.
	 */
	public watch<T>(
		key: object,
		id: EntityId,
		initial: T,
		prepare: () => (previous: T) => T
	): Accessor<T> {
		if (this.#closed) {
			return () => initial;
		}

		const entries = this.#readers.get(key) ?? new Map<EntityId, Subscription<unknown>>();
		let entry = entries.get(id) as Subscription<T> | undefined;
		if (!entry) {
			const sample = prepare();
			const current = this.#publishing || !this.world.isBusy ? sample(initial) : initial;
			const [value, setValue] = createSignal<T>(current, { equals: Object.is });
			entry = {
				value,
				refresh: () => { setValue(sample); },
				users: 0
			};

			entries.set(id, entry);
			this.#readers.set(key, entries);
			this.#active.add(entry.refresh);
		}

		entry.users++;
		onCleanup(() => {
			if (--entry.users === 0) {
				this.#active.delete(entry.refresh);
				entries.delete(id);
				if (entries.size === 0) {
					this.#readers.delete(key);
				}
			}
		});

		return entry.value;
	}

	/**
	 * @private
	 *
	 * Defers dependent computations until every live reader has sampled the tick.
	 */
	readonly #publish = (): void => {
		if (this.#active.size === 0) {
			return;
		}

		this.#publishing = true;
		try {
			batch(this.#refresh);
		} finally {
			this.#publishing = false;
		}
	};

	/**
	 * @private
	 *
	 * Reuses the same batch callback for every tick.
	 */
	readonly #refresh = (): void => {
		for (const refresh of this.#active) {
			refresh();
		}
	};

	/**
	 * @private
	 *
	 * Releases the readers when either owner shuts down. Existing accessors keep
	 * their final immutable values and no longer consult ECS storage.
	 */
	readonly #close = (): void => {
		this.#closed = true;
		this.#active.clear();
		this.#readers.clear();
	};
}
