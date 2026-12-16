import { assert } from '@dark-star/misc';

import { StoreLoader, type AssetLoader, type RegisteredLoader } from './asset-loader';
import type { AssetId, AssetIds, AssetPaths, AssetSelection } from './asset-paths';
import { AssetStatus, type AssetEntry } from './asset-state';
import { AssetStoreView, type AssetStore } from './asset-store';

/** Runtime shape used while replacing asset paths with numeric IDs. */
type AssetIdGroup = {
	readonly [name: string]: AssetId | AssetIdGroup;
};

/**
 * Assigns stable asset IDs and manages the lifecycle of decoded values.
 *
 * @remarks
 * Register URLs with {@link AssetManager.register}, then load the IDs you
 * need with {@link AssetManager.load} or {@link AssetManager.preload}. Each
 * group installed through {@link AssetManager.addLoaders} supplies a typed
 * store for reading ready values.
 *
 * One manager owns its IDs, URL registry, and loader groups. Use the same
 * manager when loading or unloading an ID it assigned.
 */
export class AssetManager implements Disposable {
	/** Base used to resolve relative URLs during registration. */
	readonly #baseURL: string | URL | undefined;
	/** Load state for each ID assigned by this manager. */
	readonly #entries = new Map<AssetId, AssetEntry>();
	/** Existing IDs keyed by resolved URL, including its query and fragment. */
	readonly #idsByURL = new Map<string, AssetId>();
	/** Registered loader bindings keyed by lowercase extension. */
	readonly #loaders = new Map<string, RegisteredLoader>();

	/** Next positive ID to assign to a new URL. */
	#nextId = 1;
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

		const values = new Map<AssetId, T>();
		const additions = new Map<string, RegisteredLoader>();

		for (const [extension, loader] of Object.entries(loaders)) {
			const key = extension.toLowerCase();
			assert(
				!this.#loaders.has(key) && !additions.has(key),
				`A loader is already registered for .${key}`
			);

			additions.set(key, new StoreLoader(loader, values));
		}

		for (const [key, load] of additions) {
			this.#loaders.set(key, load);
		}

		return new AssetStoreView(values);
	}

	/**
	 * Resolves asset paths and assigns their IDs.
	 *
	 * @remarks
	 * Paths that resolve to the same URL share an ID, including across calls
	 * to this method. Register asset paths during setup and start loading later
	 * with {@link AssetManager.load} or {@link AssetManager.preload}.
	 *
	 * @typeParam T - Shape of the asset paths to preserve in the result.
	 * @param paths - Named URLs and optional nested groups.
	 * @returns A tree with the same keys and an ID for each URL.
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
		return this.#entries.get(id)?.status;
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

		const entry = this.#entries.get(id);
		if (entry === undefined) {
			return Promise.reject(new Error(`Unknown asset ID ${id}`));
		}

		if (entry.pending !== undefined) {
			return entry.pending;
		}

		if (entry.status === AssetStatus.Ready) {
			return Promise.resolve();
		}

		const loader = this.#loaders.get(entry.extension);
		if (loader === undefined) {
			entry.status = AssetStatus.Failed;
			return Promise.reject(new Error(`No loader registered for ${entry.url}`));
		}

		const pending: Promise<void> = Promise.resolve().then(() =>
			this.#loadEntry(id, entry, loader, pending)
		);
		entry.pending = pending;
		entry.status = AssetStatus.Loading;
		return pending;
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
	public async preload(selection: AssetSelection): Promise<void> {
		const loads: Promise<void>[] = [];
		this.#collectLoads(selection, loads);
		await Promise.all(loads);
	}

	/**
	 * Releases a ready value or invalidates its current load.
	 *
	 * @remarks
	 * The ID remains registered and can be loaded again. Any decoder still
	 * running can finish, and its result is discarded and disposed.
	 *
	 * @param id - Handle to unload. Unknown IDs are ignored.
	 * @throws If the ready value's loader throws while disposing of it.
	 */
	public unload(id: AssetId): void {
		const entry = this.#entries.get(id);
		if (entry !== undefined) {
			this.#unloadEntry(id, entry);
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

		for (const [id, entry] of this.#entries) {
			try {
				this.#unloadEntry(id, entry);
			} catch (error) {
				errors.push(error);
			}
		}

		this.#entries.clear();
		this.#idsByURL.clear();
		this.#loaders.clear();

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

	/**
	 * Walks a group of asset paths and preserves its structure while assigning IDs.
	 *
	 * @param paths - Current group of named URLs or nested groups.
	 * @returns Group populated with IDs and any nested groups.
	 */
	#registerGroup(paths: AssetPaths): AssetIdGroup {
		return Object.fromEntries(
			Object.entries(paths).map(([name, value]) => [
				name,
				typeof value === 'string' ? this.#registerPath(value) : this.#registerGroup(value)
			] as const)
		);
	}

	/**
	 * Resolves a URL and creates a load record when the URL first appears.
	 *
	 * @param path - URL from a leaf in the asset path tree.
	 * @returns The existing or newly assigned ID for the resolved URL.
	 */
	#registerPath(path: string): AssetId {
		const url = new URL(path, this.#baseURL);
		const existing = this.#idsByURL.get(url.href);
		if (existing !== undefined) {
			return existing;
		}

		assert(this.#nextId <= 0xffff_ffff, 'Asset ID space is exhausted');

		const filename = url.pathname.slice(url.pathname.lastIndexOf('/') + 1);
		const dot = filename.lastIndexOf('.');
		const extension = dot === -1 ? '' : filename.slice(dot + 1).toLowerCase();
		const id = this.#nextId++;

		this.#entries.set(id, {
			url: url.href,
			extension,
			status: AssetStatus.Unloaded,
			pending: undefined
		});
		this.#idsByURL.set(url.href, id);
		return id;
	}

	/**
	 * Starts or joins the load for each leaf of a selection.
	 *
	 * @param selection - Current ID or group to visit.
	 * @param loads - Accumulator for the promises returned by the manager.
	 */
	#collectLoads(selection: AssetSelection, loads: Promise<void>[]): void {
		if (typeof selection === 'number') {
			loads.push(this.load(selection));
			return;
		}

		for (const child of Object.values(selection)) {
			this.#collectLoads(child, loads);
		}
	}

	/**
	 * Runs a registered loader and finalizes the state of its load attempt.
	 *
	 * @remarks
	 * The pending promise identifies the attempt. Only the current attempt
	 * can update failure state or clear the pending promise.
	 *
	 * @param id - Asset ID the loader will publish under.
	 * @param entry - Load record for the ID.
	 * @param loader - Registered binding for the asset's extension.
	 * @param pending - Promise shared by callers of this attempt.
	 * @returns A promise that resolves after publication or rejects on failure.
	 */
	async #loadEntry(
		id: AssetId,
		entry: AssetEntry,
		loader: RegisteredLoader,
		pending: Promise<void>
	): Promise<void> {
		try {
			assert(entry.pending === pending, `Load invalidated for ${entry.url}`);
			await loader.load(id, entry, pending);
		} catch (error) {
			if (entry.pending === pending) {
				entry.status = AssetStatus.Failed;
			}

			throw error;
		} finally {
			if (entry.pending === pending) {
				entry.pending = undefined;
			}
		}
	}

	/**
	 * Resets the load state before releasing a ready value through its loader.
	 *
	 * @param id - Asset ID to release from its typed store.
	 * @param entry - Load record whose current attempt is being invalidated.
	 */
	#unloadEntry(id: AssetId, entry: AssetEntry): void {
		const wasReady = entry.status === AssetStatus.Ready;

		entry.pending = undefined;
		entry.status = AssetStatus.Unloaded;

		if (wasReady) {
			this.#loaders.get(entry.extension)?.release(id);
		}
	}
}
