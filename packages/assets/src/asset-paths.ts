import type { AssetDescriptor } from './asset-descriptor';

/**
 * Numeric handle assigned to a URL or descriptor by an asset manager.
 *
 * @remarks
 * IDs start at `1` and fit in a `u32` ECS field. Each ID belongs to the
 * manager that assigned it and remains valid after an unload. A game can
 * use `0` as an unset value in its components.
 */
export type AssetId = number;

/**
 * Named asset URLs and descriptors with optional nested groups.
 *
 * @remarks
 * Keys organize the returned IDs. Relative URLs resolve against the asset
 * manager's base URL. A descriptor selects its loader by type and occupies
 * one leaf regardless of how many dependencies it has.
 *
 * @example
 * ```ts
 * const ids = assets.register({
 * 	models: { tank: '/assets/tank.glb' },
 * 	sounds: { explosion: '/assets/explosion.ogg' }
 * });
 * ```
 */
export type AssetPaths = {
	readonly [name: string]: string | AssetDescriptor | AssetPaths;
};

/**
 * The result of registering a tree of asset paths.
 *
 * @remarks
 * Preserves each key and level of nesting while replacing every URL or
 * descriptor with its {@link AssetId}.
 *
 * @typeParam T - Asset paths whose shape to preserve.
 */
export type AssetIds<T> = T extends string | AssetDescriptor
	? AssetId
	: T extends readonly AssetDescriptor[]
		? { readonly [K in keyof T]: AssetId }
		: { [K in keyof T]: AssetIds<T[K]> };

/**
 * Asset IDs to load as one operation.
 *
 * @remarks
 * Pass an individual ID, a group of registered IDs, or an array
 * that combines individual IDs and groups. Objects and arrays can be
 * nested, with IDs at the leaves.
 *
 * @example
 * ```ts
 * await assets.preload([ids.models, ids.sounds.explosion]);
 * ```
 */
export type AssetSelection =
	| AssetId
	| readonly AssetSelection[]
	| { readonly [name: string]: AssetSelection };
