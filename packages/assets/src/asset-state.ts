/**
 * Lifecycle states returned by an asset manager for a registered ID.
 *
 * @remarks
 * A new registration starts unloaded. Compare the result of `assets.status(id)`
 * to one of these values to decide whether to load an asset or use its
 * ready value.
 */
export const AssetStatus = {
	/** The URL is registered and the ID can be loaded. */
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
 * Mutable load state for a registered asset ID.
 *
 * @internal
 */
export interface AssetEntry {
	/** Resolved URL used as the manager's deduplication key. */
	readonly url: string;
	/** Lowercase extension without a leading dot, or an empty string. */
	readonly extension: string;
	/** Lifecycle state reported by the manager for this ID. */
	status: AssetStatus;
	/** Current load promise, whose identity determines which result can be published. */
	pending: Promise<void> | undefined;
}
