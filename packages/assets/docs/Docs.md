# Asset loading

A game can register the files for a level at startup and load each one when it is needed. `@dark-star/assets` assigns numeric IDs to URLs and stores decoded values in typed stores. Use the same ID when preloading an asset, assigning it to an entity, or reading it from a store.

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

## Load and release values

Use one store for formats that produce the same type of value. For example, an image store can use one loader for both `png` and `webp`. The loader's return type determines the type of the store's `get(id)` result. The store returns `undefined` when it has no ready value for the ID.

| Operation | Purpose |
| --- | --- |
| `load(id)` | Load one asset when needed. Concurrent calls for the same ID share the pending load. |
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
