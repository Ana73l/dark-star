import { assert } from '@dark-star/misc';

import type { AssetDependencies } from './asset-descriptor';
import type { AssetId, AssetIds } from './asset-paths';
import { AssetStatus, type AssetEntry } from './asset-state';
import type { AssetStoreView } from './asset-store';

/**
 * Loads values for one or more asset formats.
 *
 * @remarks
 * Register the loader under each extension it handles, such as `glb` and
 * `gltf`. An asset manager groups loaders that return the same type into
 * one typed store.
 *
 * @typeParam T - Value published to the store when loading succeeds.
 */
export interface AssetLoader<T> {
	/**
	 * Loads and decodes an asset.
	 *
	 * @param url - Resolved URL, including any query string or fragment.
	 * @returns A promise for the decoded value. Reject it to report a load
	 * failure to the manager and its caller.
	 */
	load(url: URL): Promise<T>;

	/**
	 * Releases resources owned by a decoded value.
	 *
	 * @remarks
	 * Called synchronously when the manager unloads or disposes of a ready
	 * asset. Also called when decoding finishes after its load was invalidated.
	 * In that case the manager discards the value before it enters the store.
	 *
	 * @param value - Decoded value to release.
	 */
	dispose?(value: T): void;
}

/**
 * Creates a value from a descriptor once all of its inputs are ready.
 *
 * @remarks
 * Read each dependency from its loader's typed store using the supplied ID.
 * A list of descriptors becomes a list of IDs in the same order. The manager
 * keeps those inputs alive through disposal of the value that uses them.
 *
 * @typeParam TData - Configuration supplied to the asset factory.
 * @typeParam TDependencies - Named input descriptors declared by the factory.
 * @typeParam T - Value published to this loader's store.
 */
export interface AssetDescriptorLoader<
	TData extends object,
	TDependencies extends AssetDependencies<keyof TDependencies>,
	T
> {
	/** Creates the asset synchronously or returns a promise for the result. */
	load(data: Readonly<TData>, dependencies: Readonly<AssetIds<TDependencies>>): T | Promise<T>;

	/**
	 * Updates a secondary index when a successful load is published or removed.
	 *
	 * @remarks
	 * Called synchronously after checking the load is still current. Invalidated
	 * loads never reach this hook. On unload the manager supplies `undefined`
	 * before disposing the value. Keep the callback synchronous and avoid
	 * re-entering the manager.
	 *
	 * @param id - Stable handle assigned by this manager.
	 * @param value - Newly decoded value, or `undefined` on removal.
	 */
	onChange?(id: AssetId, value: T | undefined): void;

	/** Releases resources owned by this value, including results of invalidated loads. */
	dispose?(value: T): void;
}

/**
 * @internal
 *
 * Operations the manager uses to dispatch and release assets across loader groups.
 */
export interface RegisteredLoader {
	/**
	 * Publishes the decoded value while the supplied promise is the entry's
	 * current load.
	 *
	 * @param entry - Source and load state of the registered asset.
	 * @param pending - Promise identifying this load attempt.
	 * @returns A promise that resolves after publication or rejects on failure
	 * or invalidation.
	 */
	load(entry: AssetEntry, pending: Promise<void>): Promise<void>;

	/**
	 * Removes and releases a published value.
	 *
	 * @param id - Asset ID whose value to release.
	 */
	release(id: AssetId): void;
}

/**
 * @internal
 *
 * Binds either kind of decoder to its group's typed store.
 *
 * @typeParam T - Decoded value published to the store.
 */
export class StoreLoader<T> implements RegisteredLoader {
	readonly #store: AssetStoreView<T>;
	readonly #decode: (entry: AssetEntry) => T | Promise<T>;
	readonly #dispose?: (value: T) => void;
	readonly #onChange?: (id: AssetId, value: T | undefined) => void;

	public constructor(
		store: AssetStoreView<T>,
		decode: (entry: AssetEntry) => T | Promise<T>,
		dispose?: (value: T) => void,
		onChange?: (id: AssetId, value: T | undefined) => void
	) {
		this.#store = store;
		this.#decode = decode;
		this.#dispose = dispose;
		this.#onChange = onChange;
	}

	/** {@inheritDoc RegisteredLoader.load} */
	public async load(entry: AssetEntry, pending: Promise<void>): Promise<void> {
		const value = await this.#decode(entry);

		if (entry.pending !== pending) {
			this.#dispose?.(value);
			assert(false, `Load invalidated for ${entry.name}`);
		}

		try {
			this.#onChange?.(entry.id, value);
		} catch (error) {
			this.#dispose?.(value);
			throw error;
		}

		this.#store.set(entry.id, value);
		entry.loader = this;
		entry.status = AssetStatus.Ready;
	}

	/** {@inheritDoc RegisteredLoader.release} */
	public release(id: AssetId): void {
		const value = this.#store.get(id);
		if (this.#store.delete(id)) {
			// Ownership distinguishes a published undefined value from an absent ID.
			try {
				this.#onChange?.(id, undefined);
			} finally {
				this.#dispose?.(value as T);
			}
		}
	}
}
