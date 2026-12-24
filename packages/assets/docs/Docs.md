# Asset loading

A level can combine files from a server with terrain generated from a few parameters. `@dark-star/assets` assigns numeric IDs to both and keeps the loaded values in typed stores. Use the same ID when preloading an asset, assigning it to an entity, or reading it from a store.

## Install

Add the asset manager to your project.

```sh
npm install @dark-star/assets
```

```sh
pnpm add @dark-star/assets
```

## Register and load an asset

Register a loader by file extension, then pass your URLs to `register()`. The returned IDs follow the same keys and groups as the paths. This browser example loads a text file served at `/assets/arena.txt`.

```js
import { AssetManager } from '@dark-star/assets';

const assets = new AssetManager();
const briefings = assets.addLoaders({
	txt: {
		async load(url) {
			const response = await fetch(url);
			if (!response.ok) {
				throw new Error(`Failed to load ${url} (${response.status})`);
			}

			return response.text();
		}
	}
});

const ids = assets.register({
	levels: { arena: '/assets/arena.txt' }
});

await assets.load(ids.levels.arena);
const briefing = briefings.get(ids.levels.arena);
```

Relative paths resolve against the current location by default. Pass a base URL to `new AssetManager(baseURL)` to resolve paths against another location, such as a directory on your asset server. Loader keys use extensions without a leading dot. Paths that resolve to the same URL share an ID and a decoded value.

## Asset descriptors

An asset descriptor records how to produce an asset. For example, a ramp needs a length and a rise, while a flood map needs the ramp's elevations and a water level. Both can be declared before a world exists because creating a descriptor only records its inputs.

Define each type with a unique, case-sensitive name. Pass configuration as the first argument to its factory and any dependencies as the second. When loading the flood map, the manager first generates the ramp and passes its numeric ID to the flood map loader. The loader can then read the elevations from the ramp store.

<!-- language-tabs -->

#### JavaScript

```js
import { AssetManager, assetType } from '@dark-star/assets';

const Ramp = assetType('terrain/ramp');
const FloodMap = assetType('terrain/flood-map');

const ramp = Ramp({ length: 64, rise: 8 });
const flood = FloodMap({ waterLevel: 3 }, { ramp });

const assets = new AssetManager();
const ramps = assets.addLoader(Ramp, {
	load({ length, rise }) {
		return Float32Array.from({ length: length + 1 }, (_, x) => x * rise / length);
	}
});
const floods = assets.addLoader(FloodMap, {
	load({ waterLevel }, { ramp }) {
		const heights = ramps.get(ramp);
		if (!heights) {
			throw new Error('Missing ramp elevations');
		}

		return Uint8Array.from(heights, (height) => Number(height < waterLevel));
	}
});

const ids = await assets.preload({ flood });
const flooded = floods.get(ids.flood);
```

#### TypeScript

```ts
import { AssetManager, assetType } from '@dark-star/assets';

const Ramp = assetType<{ length: number; rise: number }>('terrain/ramp');
const FloodMap = assetType<
	{ waterLevel: number },
	{ ramp: ReturnType<typeof Ramp> }
>('terrain/flood-map');

const ramp = Ramp({ length: 64, rise: 8 });
const flood = FloodMap({ waterLevel: 3 }, { ramp });

const assets = new AssetManager();
const ramps = assets.addLoader(Ramp, {
	load({ length, rise }) {
		return Float32Array.from({ length: length + 1 }, (_, x) => x * rise / length);
	}
});
const floods = assets.addLoader(FloodMap, {
	load({ waterLevel }, { ramp }) {
		const heights = ramps.get(ramp);
		if (!heights) {
			throw new Error('Missing ramp elevations');
		}

		return Uint8Array.from(heights, (height) => Number(height < waterLevel));
	}
});

const ids = await assets.preload({ flood });
const flooded = floods.get(ids.flood);
```

<!-- /language-tabs -->

Each dependency can be a descriptor or an ordered list of descriptors. The loader receives IDs under the same keys and in the same order. Only the dependency argument creates these links, so the manager can skip scanning configuration data such as large vertex buffers.

The factory takes a shallow snapshot of plain configuration objects and copies dependency lists. Keep nested objects and typed arrays unchanged while the descriptor is in use. Reusing the same descriptor shares an ID within a manager. Calling the factory twice creates two distinct assets, even with identical options.

### Index loaded assets

A renderer can keep a table of animation durations keyed by clip ID. Implement `onChange(id, value)` on the descriptor loader to update the table when a load is ready for publication. The manager checks that the load is still current first, so an old request that finishes after cancellation cannot overwrite a newer entry.

On removal, the manager calls `onChange(id, undefined)` before disposing of the value. Keep the callback synchronous and avoid calling back into the manager. Use `dispose(value)` for cleanup because it also runs for decoded values that were never published.

### Sharing a dependency

Two flood maps at different water levels can share the same ramp. Loading both generates the elevations once. Unloading the first map keeps the ramp available to the second, and unloading the last map releases the ramp. Loading the ramp directly with `load()` or `preload()` keeps it available until its own ID is unloaded as well.

## Load and release values

Use one store for formats that produce the same type of value. For example, an image store can use one loader for both `png` and `webp`. The loader's return type determines the type of the store's `get(id)` result. The store returns `undefined` when it has no ready value for the ID.

| Operation | Purpose |
| --- | --- |
| `load(id)` | Load one asset when needed. Concurrent calls for the same ID share the pending load. |
| `preload(paths)` | Register and load a group of URLs and descriptors, returning their IDs. |
| `preload(selection)` | Load a group or a list of IDs before use, such as `assets.preload(ids.levels)`. |
| `status(id)` | Check whether an ID is `AssetStatus.Unloaded`, `Loading`, `Ready`, or `Failed`. |
| `unload(id)` | Release the decoded value. The ID remains available for a later load. |

Supply a loader's `dispose(value)` hook when the decoded value owns resources that require explicit cleanup. Close a standalone manager with `dispose()` or a `using` declaration when the application is finished with it.

## Use assets with a world or renderer

| Guide | Use it for |
| --- | --- |
| [Assets plugin](/dark-star/plugins/assets/) | Install a world-local manager, add loaders from resource factories, and preload assets during startup. |
| [Renderer integrations](renderers.md) | Load Three.js models, Babylon.js asset containers, and images for Canvas 2D. |

See the [Assets API Reference](/dark-star/api/dark-star/assets/) for the standalone manager and the ECS integration.
