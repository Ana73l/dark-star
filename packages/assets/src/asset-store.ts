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
	/** Increases when a ready value is published or removed from this store. */
	readonly revision: number;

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
 * Stores a loader group's ready values and tracks publication changes.
 *
 * @internal
 */
export class AssetStoreView<T> implements AssetStore<T> {
	readonly #values = new Map<AssetId, T>();
	#revision = 0;

	public get revision(): number {
		return this.#revision;
	}

	public get(id: AssetId): T | undefined {
		return this.#values.get(id);
	}

	/** Publishes a ready value. */
	public set(id: AssetId, value: T): void {
		this.#values.set(id, value);
		this.#revision++;
	}

	/** Removes a ready value and advances the revision when the value existed. */
	public delete(id: AssetId): boolean {
		if (!this.#values.delete(id)) {
			return false;
		}

		this.#revision++;
		return true;
	}
}
