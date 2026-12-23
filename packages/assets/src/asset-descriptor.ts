import { assert } from '@dark-star/misc';

// Keep descriptors recognizable across ESM and CommonJS copies of the package.
const descriptor = Symbol.for('@dark-star/assets/descriptor');

/**
 * Named inputs to a generated asset. Lists preserve their order and may share entries.
 * The mapped constraint accepts both type aliases and interfaces with named fields.
 */
export type AssetDependencies<Keys extends PropertyKey = string> = {
	readonly [K in Keys]?: AssetDescriptor | readonly AssetDescriptor[] | undefined;
};

/**
 * Describes one asset independently of the manager that will load it.
 *
 * @remarks
 * A descriptor can be declared at module scope and registered with multiple
 * managers. Only `dependencies` contributes edges to the asset graph. The
 * manager never searches `data` for asset references.
 *
 * @typeParam TData - Configuration passed to the loader.
 * @typeParam TDependencies - Named descriptors required by the loader.
 */
export interface AssetDescriptor<
	TData extends object = object,
	TDependencies extends AssetDependencies<keyof TDependencies> = AssetDependencies
> {
	readonly [descriptor]: true;
	/** Stable key used to find the loader in each manager. */
	readonly type: string;
	/** Read-only configuration supplied by the asset author. */
	readonly data: Readonly<TData>;
	/** Inputs to load before decoding this asset. */
	readonly dependencies?: Readonly<TDependencies>;
}

/** A callable asset factory that also identifies its loader in an asset manager. */
export interface AssetType<
	TData extends object,
	TDependencies extends AssetDependencies<keyof TDependencies> = Record<string, never>
> {
	/** Stable, case-sensitive loader key shared by all descriptors from this factory. */
	readonly type: string;

	/** Declares an asset. Only types with required dependency fields need a second argument. */
	(
		data: TData,
		...inputs: {} extends TDependencies ? [dependencies?: TDependencies] : [dependencies: TDependencies]
	): AssetDescriptor<TData, TDependencies>;
}

/** Recognizes a factory-created descriptor even when a registration group has keys named type and data. */
export const isAssetDescriptor = (value: unknown): value is AssetDescriptor =>
	typeof value === 'object' && value !== null && Object.hasOwn(value, descriptor);

/** Snapshot lists so changes to the caller's arrays cannot change the declared graph. */
const snapshotDependencies = <T extends AssetDependencies<keyof T>>(dependencies: T): AssetDependencies => {
	assert(
		dependencies !== null && typeof dependencies === 'object' && !Array.isArray(dependencies),
		'Asset dependencies must be a named group'
	);
	const inputs = Object.entries(dependencies).map(([key, input]) => {
		if (Array.isArray(input)) {
			const list = Array.from(input);
			assert(list.every(isAssetDescriptor), `Invalid asset dependency list: ${key}`);
			return [key, Object.freeze(list)];
		}

		assert(input === undefined || isAssetDescriptor(input), `Invalid asset dependency: ${key}`);
		return [key, input];
	});

	return Object.freeze(Object.fromEntries(inputs));
};

/**
 * Defines an asset type without registering a loader or allocating an ID.
 *
 * @remarks
 * Use a namespaced key so independently authored plugins can install loaders
 * in the same manager. The factory snapshots the dependency map and its lists,
 * retaining each child descriptor by reference. Keep nested data such as typed
 * arrays unchanged while a descriptor is in use.
 *
 * @param type - Stable name used by {@link AssetManager.addLoader}.
 * @returns A reusable factory for descriptors of this type.
 *
 * @example
 * ```ts
 * import { assetType } from '@dark-star/assets';
 *
 * const Heightmap = assetType<{ width: number; height: number; seed: number }>('terrain/heightmap');
 * const hills = Heightmap({ width: 256, height: 256, seed: 42 });
 * ```
 */
export const assetType = <
	TData extends object,
	TDependencies extends AssetDependencies<keyof TDependencies> = Record<string, never>
>(type: string): AssetType<TData, TDependencies> => {
	assert(typeof type === 'string' && type.trim().length > 0, 'An asset type needs a non-empty name');

	const create = (data: TData, dependencies?: TDependencies): AssetDescriptor<TData, TDependencies> => {
		assert(data !== null && typeof data === 'object', 'Asset data must be an object');
		const config = Object.getPrototypeOf(data) === Object.prototype ? Object.freeze({ ...data }) : data;
		const value = dependencies === undefined
			? { type, data: config }
			: { type, data: config, dependencies: snapshotDependencies(dependencies) };

		Object.defineProperty(value, descriptor, { value: true });
		return Object.freeze(value) as AssetDescriptor<TData, TDependencies>;
	};

	return Object.freeze(Object.assign(create, { type }));
};
