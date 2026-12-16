import type { AssetId } from './asset-paths';

/**
 * Read access to the decoded values produced by a group of loaders.
 *
 * @remarks
 * Use the same store throughout the asset lifecycle. The manager publishes
 * ready values to it and removes them on unload or disposal.
 *
 * @typeParam T - Decoded value shared by the loaders in this group.
 */
export interface AssetStore<T> {
	/**
	 * Looks up a ready value from this store.
	 *
	 * @param id - Handle assigned by the manager that created the store.
	 * @returns The decoded value, or `undefined` when this store has no ready
	 * value for the ID.
	 */
	get(id: AssetId): T | undefined;
}

/**
 * Exposes a group's value map through the store interface.
 *
 * @typeParam T - Decoded value stored in the shared map.
 * @internal
 */
export class AssetStoreView<T> implements AssetStore<T> {
	/** Live view of the map updated by the group's loaders. */
	readonly #values: ReadonlyMap<AssetId, T>;

	/**
	 * Creates a view that shares its backing map with the loaders.
	 *
	 * @param values - Values indexed by asset ID.
	 */
	public constructor(values: ReadonlyMap<AssetId, T>) {
		this.#values = values;
	}

	/** {@inheritDoc AssetStore.get} */
	public get(id: AssetId): T | undefined {
		return this.#values.get(id);
	}
}
