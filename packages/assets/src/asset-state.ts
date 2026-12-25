import type { AssetDependencies } from './asset-descriptor';
import type { RegisteredLoader } from './asset-loader';
import type { AssetId, AssetIds } from './asset-paths';

/**
 * Lifecycle states returned by an asset manager for a registered ID.
 *
 * @remarks
 * A new registration starts unloaded. Compare the result of `assets.status(id)`
 * to one of these values to decide whether to load an asset or use its
 * ready value.
 */
export const AssetStatus = {
	/** The asset is registered and the ID can be loaded. */
	Unloaded: 0,
	/** A load for the ID is in progress. */
	Loading: 1,
	/** The decoded value is available in its typed store. */
	Ready: 2,
	/** Loading failed. A subsequent call to `load()` can try again. */
	Failed: 3
} as const;

/** Union of the numeric asset lifecycle states. */
export type AssetStatus = (typeof AssetStatus)[keyof typeof AssetStatus];

/**
 * @internal
 *
 * The manager resolves dependency IDs once, preserving the names and list
 * order for the loader. Input entries are retained while a load uses them.
 */
export interface DescriptorSource {
	readonly data: object;
	readonly dependencies: AssetIds<AssetDependencies>;
	readonly inputs: readonly AssetEntry[];
}

/**
 * @internal
 *
 * Mutable load state for a registered asset ID.
 */
export interface AssetEntry {
	/** Numeric handle in the owning manager. */
	readonly id: AssetId;
	/** Resolved URL or declared asset type. */
	readonly name: string;
	/** Lowercase extension for URL entries, including the empty extension. */
	readonly extension?: string;
	/** Loader inputs for assets declared with a descriptor. */
	readonly source?: DescriptorSource;
	/** Whether the caller has directly requested this asset. */
	direct: boolean;
	/** Number of incoming references from loading or ready assets. */
	users: number;
	/** Binding that owns the ready value, retained through asynchronous disposal. */
	loader?: RegisteredLoader;
	/** Lifecycle state reported by the manager for this ID. */
	status: AssetStatus;
	/** Current load promise, whose identity determines which result can be published. */
	pending: Promise<void> | undefined;
}
