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
 * Reads a loader group's values from the manager's shared arrays.
 *
 * @remarks
 * Each ID has one slot across all loader groups. The owner identifies the
 * group that published the value, so a group can safely read its own type
 * and track its revision independently of other groups.
 *
 * @internal
 */
export class AssetStoreView<T> implements AssetStore<T> {
	readonly #owners: (AssetStoreView<unknown> | undefined)[];
	readonly #values: unknown[];
	#revision = 0;

	public constructor(owners: (AssetStoreView<unknown> | undefined)[], values: unknown[]) {
		this.#owners = owners;
		this.#values = values;
	}

	public get revision(): number {
		return this.#revision;
	}

	public get(id: AssetId): T | undefined {
		const index = id - 1;
		return this.#owners[index] === this ? (this.#values[index] as T) : undefined;
	}

	/** Publishes a ready value. */
	public set(id: AssetId, value: T): void {
		const index = id - 1;
		this.#owners[index] = this;
		this.#values[index] = value;
		this.#revision++;
	}

	/** Removes a ready value and advances the revision when the value existed. */
	public delete(id: AssetId): boolean {
		const index = id - 1;
		if (this.#owners[index] !== this) {
			return false;
		}

		this.#owners[index] = undefined;
		this.#values[index] = undefined;
		this.#revision++;
		return true;
	}
}
