import { assert } from '@dark-star/misc';

import { isAssetDescriptor, type AssetDependencies, type AssetDescriptor, type AssetType } from './asset-descriptor';
import { StoreLoader, type AssetDescriptorLoader, type AssetLoader, type RegisteredLoader } from './asset-loader';
import type { AssetId, AssetIds, AssetPaths, AssetSelection } from './asset-paths';
import { AssetStatus, type AssetEntry, type DescriptorSource } from './asset-state';
import { AssetStoreView, type AssetStore } from './asset-store';

/** Asset IDs start at one and must fit in an unsigned 32-bit component field. */
const MAX_ASSET_ID = 0xffff_ffff;

/** Runtime shape used while replacing asset paths with numeric IDs. */
type AssetIdGroup = {
	readonly [name: string]: AssetId | AssetIdGroup;
};

/** A preload accepts either registered IDs or a group of new sources. */
const containsSources = (value: AssetSelection | AssetPaths | AssetDescriptor | string): boolean => {
	if (typeof value === 'number' || Array.isArray(value)) {
		return false;
	}

	return typeof value === 'string' || isAssetDescriptor(value) || Object.values(value).some(containsSources);
};

/**
 * Assigns stable asset IDs and manages the lifecycle of decoded values.
 *
 * @remarks
 * Register URLs or descriptors with {@link AssetManager.register}, then load
 * the IDs with {@link AssetManager.load} or {@link AssetManager.preload}.
 * Both {@link AssetManager.addLoaders} and {@link AssetManager.addLoader}
 * supply typed stores for reading ready values.
 *
 * One manager owns its IDs, sources, and loader groups. Use the same
 * manager when loading or unloading an ID it assigned.
 */
export class AssetManager implements Disposable {
	/** Base used to resolve relative URLs during registration. */
	readonly #baseURL: string | URL | undefined;
	/** IDs start at one. Each registration appends one slot to all three arrays. */
	readonly #entries: AssetEntry[] = [];
	/** Store that published each ready value, including values of `undefined`. */
	readonly #owners: (AssetStoreView<unknown> | undefined)[] = [];
	/** Decoded values shared by the manager's typed store views. */
	readonly #values: unknown[] = [];
	/** URLs use their resolved address. Descriptors use object identity. */
	readonly #sources = new Map<string | AssetDescriptor, AssetEntry>();
	/** Registered loader bindings keyed by lowercase extension. */
	readonly #loaders = new Map<string, RegisteredLoader>();
	/** Descriptor keys are case-sensitive and independent of file extensions. */
	readonly #types = new Map<string, RegisteredLoader>();

	/** Whether disposal has started and the manager is closed to new work. */
	#disposed = false;

	/**
	 * Creates an empty manager with a base for resolving asset paths.
	 *
	 * @param baseURL - Base for relative URLs. Defaults to the current
	 * location when the runtime provides one. Pass an explicit base if you
	 * use relative paths in a runtime without a location.
	 */
	public constructor(baseURL: string | URL | undefined = globalThis.location?.href) {
		this.#baseURL = baseURL;
	}

	/**
	 * Resolves a file location against the same base as {@link AssetManager.register}.
	 * Descriptor loaders can use this for embedded paths without registering a second asset.
	 *
	 * @param path - Relative or absolute URL supplied by the asset author.
	 * @returns A new URL including any query string and fragment.
	 */
	public resolveURL(path: string): URL {
		return new URL(path, this.#baseURL);
	}

	/**
	 * Installs format loaders with a shared output type.
	 *
	 * @remarks
	 * Use file extensions without a leading dot. Keys are matched
	 * case-insensitively against the final extension of the URL's pathname.
	 * A registration with a conflicting key fails before any loaders in
	 * that group are installed.
	 *
	 * @typeParam T - Decoded value returned by the loaders in this group.
	 * @param loaders - Decoders indexed by extension, such as `glb` and `gltf`.
	 * @returns A typed view of the ready values produced by this group.
	 * @throws If the manager is disposed or a format key is duplicated.
	 */
	public addLoaders<T>(loaders: Readonly<Record<string, AssetLoader<T>>>): AssetStore<T> {
		assert(!this.#disposed, 'Asset manager is disposed');

		const store = new AssetStoreView<T>(this.#owners, this.#values);
		const additions = new Map<string, RegisteredLoader>();

		for (const [extension, loader] of Object.entries(loaders)) {
			const key = extension.toLowerCase();
			assert(
				!this.#loaders.has(key) && !additions.has(key),
				`A loader is already registered for .${key}`
			);

			const decode = (entry: AssetEntry) => loader.load(new URL(entry.name));
			additions.set(key, new StoreLoader(store, decode, loader.dispose?.bind(loader)));
		}

		for (const [key, load] of additions) {
			this.#loaders.set(key, load);
		}

		return store;
	}

	/**
	 * Installs a loader for a descriptor type in this manager.
	 *
	 * @remarks
	 * The same type can produce different values in different managers. A
	 * descriptor may be registered before its loader is installed. Install the
	 * loader before loading any asset of that type.
	 *
	 * @param factory - Factory returned by {@link assetType}.
	 * @param loader - Creates and optionally disposes the decoded value.
	 * @returns A typed view of this loader's ready values.
	 * @throws If the manager is disposed or the type already has a loader.
	 */
	public addLoader<TData extends object, TDependencies extends AssetDependencies<keyof TDependencies>, T>(
		factory: AssetType<TData, TDependencies>,
		loader: AssetDescriptorLoader<TData, TDependencies, T>
	): AssetStore<T> {
		assert(!this.#disposed, 'Asset manager is disposed');
		assert(typeof factory === 'function' && typeof factory.type === 'string', 'Expected an asset type factory');
		const { type } = factory;
		assert(!this.#types.has(type), `A loader is already registered for ${type}`);

		const store = new AssetStoreView<T>(this.#owners, this.#values);
		const decode = (entry: AssetEntry) => {
			assert(entry.source, 'Expected a descriptor source');
			const { data, dependencies } = entry.source;

			return loader.load(data as TData, dependencies as AssetIds<TDependencies>);
		};

		this.#types.set(
			type,
			new StoreLoader(
				store,
				decode,
				loader.dispose?.bind(loader),
				loader.onChange?.bind(loader)
			)
		);

		return store;
	}

	/**
	 * Resolves asset paths and descriptors and assigns their IDs.
	 *
	 * @remarks
	 * Paths that resolve to the same URL share an ID. Reusing the same descriptor
	 * also reuses its ID, including when it appears in another asset's dependencies.
	 * Register assets during setup and start loading later
	 * with {@link AssetManager.load} or {@link AssetManager.preload}.
	 *
	 * @typeParam T - Shape of the asset paths to preserve in the result.
	 * @param paths - Named URLs, descriptors and optional nested groups.
	 * @returns A tree with the same keys and an ID for each asset.
	 * @throws If the manager is disposed, a URL cannot be resolved, or the
	 * `u32` ID range is exhausted.
	 */
	public register<const T extends AssetPaths>(paths: T): AssetIds<T> {
		assert(!this.#disposed, 'Asset manager is disposed');
		return this.#registerGroup(paths) as AssetIds<T>;
	}

	/**
	 * Reads the current lifecycle state of an asset.
	 *
	 * @param id - Handle returned by this manager.
	 * @returns The {@link AssetStatus} for the ID, or `undefined` for an unknown ID.
	 */
	public status(id: AssetId): AssetStatus | undefined {
		return this.#entries[id - 1]?.status;
	}

	/**
	 * Loads the value for a registered ID into its typed store.
	 *
	 * @remarks
	 * Concurrent callers share the same in-flight promise. A ready asset
	 * resolves immediately. A subsequent call can retry a failed load.
	 *
	 * @param id - Handle returned by this manager.
	 * @returns A promise that resolves when the value is ready. It rejects if
	 * the ID is unknown, the manager is disposed, a loader is missing or fails,
	 * or the load is invalidated before publication.
	 */
	public load(id: AssetId): Promise<void> {
		if (this.#disposed) {
			return Promise.reject(new Error('Asset manager is disposed'));
		}

		const entry = this.#entries[id - 1];
		if (entry === undefined) {
			return Promise.reject(new Error(`Unknown asset ID ${id}`));
		}

		entry.direct = true;
		return this.#load(entry);
	}

	/**
	 * Starts or joins the loads for a selection of assets.
	 *
	 * @remarks
	 * The loads may run concurrently. A failed load rejects the returned
	 * promise while other loads that have already started can still finish.
	 *
	 * @param selection - An ID, a registered group, or an array of selections.
	 * @returns A promise that resolves after every selected value is ready.
	 */
	public preload(selection: AssetSelection): Promise<void>;

	/**
	 * Registers and loads a group of sources in one call.
	 *
	 * @param paths - Named descriptors, URLs and optional nested groups.
	 * @returns The same tree of IDs as {@link AssetManager.register} once the assets are ready.
	 */
	public preload<const T extends AssetPaths>(paths: T): Promise<AssetIds<T>>;

	public async preload(selection: AssetSelection | AssetPaths): Promise<void | AssetSelection> {
		const ids = containsSources(selection) ? this.register(selection as AssetPaths) : undefined;
		const loads: Promise<void>[] = [];
		this.#collectLoads(ids ?? (selection as AssetSelection), loads);
		await Promise.all(loads);
		return ids;
	}

	/**
	 * Releases a ready value or invalidates its current load.
	 *
	 * @remarks
	 * The ID remains registered and can be loaded again. A dependency stays
	 * ready while a parent uses it. Any decoder still running can finish,
	 * and its result is discarded and disposed.
	 *
	 * @param id - Handle to unload. Unknown IDs are ignored.
	 * @throws If the ready value's loader throws while disposing of it.
	 */
	public unload(id: AssetId): void {
		const entry = this.#entries[id - 1];
		if (entry !== undefined) {
			entry.direct = false;
			if (entry.users === 0) {
				this.#unloadEntry(entry);
			}
		}
	}

	/**
	 * Closes the manager and releases its ready values.
	 *
	 * @remarks
	 * Pending loads are invalidated. Their decoders may finish later, at
	 * which point their results are discarded and disposed. Calling
	 * `dispose()` again has no effect.
	 *
	 * @throws An `AggregateError` if one or more ready values fail to dispose.
	 */
	public dispose(): void {
		if (this.#disposed) {
			return;
		}

		this.#disposed = true;
		const errors: unknown[] = [];

		for (const entry of this.#entries) {
			entry.direct = false;
			if (entry.users === 0 || entry.status === AssetStatus.Loading) {
				try {
					this.#unloadEntry(entry);
				} catch (error) {
					errors.push(error);
				}
			}
		}

		this.#entries.length = 0;
		this.#trimStores();
		this.#sources.clear();
		this.#loaders.clear();
		this.#types.clear();

		if (errors.length > 0) {
			throw new AggregateError(errors, 'Asset disposal failed');
		}
	}

	/**
	 * Closes the manager when a `using` scope exits.
	 *
	 * @remarks Delegates to {@link AssetManager.dispose} for cleanup and error handling.
	 */
	public [Symbol.dispose](): void {
		this.dispose();
	}

	/** Preserves nested groups, stopping at URL and descriptor leaves. */
	#registerGroup(paths: AssetPaths): AssetIdGroup {
		return Object.fromEntries(
			Object.entries(paths).map(([name, value]) => {
				if (typeof value === 'string') {
					return [name, this.#registerPath(value).id];
				}

				assert(value !== null && typeof value === 'object', `Expected a URL, descriptor or group for ${name}`);
				return [name, isAssetDescriptor(value) ? this.#registerDescriptor(value).id : this.#registerGroup(value)];
			})
		);
	}

	/** Resolves the URL before looking up its ID, including query and fragment. */
	#registerPath(path: string): AssetEntry {
		const url = this.resolveURL(path);
		const existing = this.#sources.get(url.href);
		if (existing !== undefined) {
			return existing;
		}

		const filename = url.pathname.slice(url.pathname.lastIndexOf('/') + 1);
		const dot = filename.lastIndexOf('.');
		const extension = dot === -1 ? '' : filename.slice(dot + 1).toLowerCase();
		return this.#register(url.href, extension);
	}

	/** Registers only declared dependencies and preserves the loader's named input shape. */
	#registerDescriptor(descriptor: AssetDescriptor): AssetEntry {
		const existing = this.#sources.get(descriptor);
		if (existing !== undefined) {
			return existing;
		}

		const inputs: AssetEntry[] = [];
		const resolve = (child: AssetDescriptor) => {
			const entry = this.#registerDescriptor(child);
			inputs.push(entry);
			return entry.id;
		};
		const dependencies = Object.entries(descriptor.dependencies ?? {}).map(([key, child]) => {
			if (child === undefined) {
				return [key, undefined];
			}

			return [key, isAssetDescriptor(child) ? resolve(child) : Object.freeze(child.map(resolve))];
		});

		return this.#register(descriptor, undefined, {
			data: descriptor.data,
			dependencies: Object.freeze(Object.fromEntries(dependencies)),
			inputs
		});
	}

	/** URLs and generated assets share one manager-local u32 ID space. */
	#register(key: string | AssetDescriptor, extension?: string, source?: DescriptorSource): AssetEntry {
		assert(this.#entries.length < MAX_ASSET_ID, 'Asset ID space is exhausted');
		const entry: AssetEntry = {
			id: this.#entries.length + 1,
			name: typeof key === 'string' ? key : key.type,
			extension,
			source,
			direct: false,
			users: 0,
			loader: undefined,
			status: AssetStatus.Unloaded,
			pending: undefined
		};
		this.#entries.push(entry);
		this.#owners.push(undefined);
		this.#values.push(undefined);
		this.#sources.set(key, entry);
		return entry;
	}

	/** Starts or joins the load for each leaf of a selection. */
	#collectLoads(selection: AssetSelection, loads: Promise<void>[]): void {
		if (typeof selection === 'number') {
			loads.push(this.load(selection));
			return;
		}

		for (const child of Object.values(selection)) {
			this.#collectLoads(child, loads);
		}
	}

	/** Starts or joins a load without giving an implicit dependency a direct owner. */
	#load(entry: AssetEntry): Promise<void> {
		if (entry.pending !== undefined) {
			return entry.pending;
		}

		if (entry.status === AssetStatus.Ready) {
			return Promise.resolve();
		}

		const loader = entry.extension === undefined
			? this.#types.get(entry.name)
			: this.#loaders.get(entry.extension);
		if (loader === undefined) {
			entry.status = AssetStatus.Failed;
			entry.direct = false;
			return Promise.reject(new Error(`No loader registered for ${entry.name}`));
		}

		const pending: Promise<void> = Promise.resolve().then(() => this.#loadEntry(entry, loader, pending));
		entry.pending = pending;
		entry.status = AssetStatus.Loading;
		return pending;
	}

	/**
	 * Resolves the inputs before calling the loader. Only the current load
	 * attempt can publish its result, update failure state or clear the promise.
	 */
	async #loadEntry(entry: AssetEntry, loader: RegisteredLoader, pending: Promise<void>): Promise<void> {
		assert(entry.pending === pending, `Load invalidated for ${entry.name}`);
		const inputs = entry.source?.inputs;
		try {
			if (inputs?.length) {
				await Promise.all(inputs.map((input) => {
					input.users++;
					return this.#load(input);
				}));
				assert(entry.pending === pending, `Load invalidated for ${entry.name}`);
			}

			await loader.load(entry, pending);
		} catch (error) {
			if (entry.pending === pending) {
				entry.status = AssetStatus.Failed;
				entry.direct = false;
			}

			this.#releaseInputs(inputs);
			throw error;
		} finally {
			if (entry.pending === pending) {
				entry.pending = undefined;
			}
		}
	}

	/** Resets the load state before releasing a ready value through its loader. */
	#unloadEntry(entry: AssetEntry): void {
		const loader = entry.loader;
		entry.loader = undefined;
		entry.pending = undefined;
		entry.status = AssetStatus.Unloaded;

		if (loader !== undefined) {
			try {
				loader.release(entry.id);
			} finally {
				this.#releaseInputs(entry.source?.inputs);
			}
		}
	}

	/** Each attempt owns its inputs until it fails or its published value is released. */
	#releaseInputs(inputs?: readonly AssetEntry[]): void {
		if (inputs === undefined) {
			return;
		}

		let errors: unknown[] | undefined;
		for (const input of inputs) {
			input.users--;
			if (input.users === 0 && !input.direct && input.status !== AssetStatus.Failed) {
				try {
					this.#unloadEntry(input);
				} catch (error) {
					(errors ??= []).push(error);
				}
			}
		}

		if (this.#disposed && this.#entries.length === 0) {
			this.#trimStores();
		}

		if (errors) {
			throw new AggregateError(errors, 'Asset dependency disposal failed');
		}
	}

	/** Keep inputs of unfinished decoders addressable until their final release. */
	#trimStores(): void {
		let length = this.#owners.length;
		while (length > 0 && this.#owners[length - 1] === undefined) {
			length--;
		}
		this.#owners.length = length;
		this.#values.length = length;
	}
}
