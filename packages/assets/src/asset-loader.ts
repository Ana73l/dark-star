import { assert } from '@dark-star/misc';

import type { AssetId } from './asset-paths';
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
 * Operations the manager uses to dispatch and release assets across loader groups.
 *
 * @internal
 */
export interface RegisteredLoader {
	/**
	 * Publishes the decoded value while the supplied promise is the entry's
	 * current load.
	 *
	 * @param id - Asset ID under which to store the value.
	 * @param entry - URL and load state of the registered asset.
	 * @param pending - Promise identifying this load attempt.
	 * @returns A promise that resolves after publication or rejects on failure
	 * or invalidation.
	 */
	load(id: AssetId, entry: AssetEntry, pending: Promise<void>): Promise<void>;

	/**
	 * Removes and releases a published value.
	 *
	 * @param id - Asset ID whose value to release.
	 */
	release(id: AssetId): void;
}

/**
 * Binds a format loader to the typed map shared by its group.
 *
 * @typeParam T - Decoded value stored in the group's map.
 * @internal
 */
export class StoreLoader<T> implements RegisteredLoader {
	/** Decoder and optional disposal hook supplied for this format. */
	readonly #loader: AssetLoader<T>;
	/** Ready values shared with other loaders in this group. */
	readonly #store: AssetStoreView<T>;

	/**
	 * Creates a loader that publishes into the group's existing map.
	 *
	 * @param loader - Implementation that decodes and disposes format values.
	 * @param store - Typed store shared by the loader group.
	 */
	public constructor(loader: AssetLoader<T>, store: AssetStoreView<T>) {
		this.#loader = loader;
		this.#store = store;
	}

	/** {@inheritDoc RegisteredLoader.load} */
	public async load(id: AssetId, entry: AssetEntry, pending: Promise<void>): Promise<void> {
		const value = await this.#loader.load(new URL(entry.url));

		if (entry.pending !== pending) {
			this.#loader.dispose?.(value);
			assert(false, `Load invalidated for ${entry.url}`);
		}

		this.#store.set(id, value);
		entry.status = AssetStatus.Ready;
	}

	/** {@inheritDoc RegisteredLoader.release} */
	public release(id: AssetId): void {
		const value = this.#store.get(id);
		if (this.#store.delete(id)) {
			// A successful deletion confirms that the map held a value for this ID.
			this.#loader.dispose?.(value as T);
		}
	}
}
