# @dark-star/assets

Asset loading and typed stores for games and applications. Register files and generated assets together, then load them by numeric ID. Use the asset manager on its own or in a world built with [`@dark-star/ecs`](https://github.com/Ana73l/dark-star).

## Install

Install the package on its own or add it to a project that already uses `@dark-star/ecs`.

```sh
npm install @dark-star/assets
```

```sh
pnpm add @dark-star/assets
```

Install both packages to use the ECS plugin in a new project.

```sh
npm install @dark-star/ecs @dark-star/assets
```

```sh
pnpm add @dark-star/ecs @dark-star/assets
```

## Usage

### Standalone

Register loaders by file extension. Each group of loaders returns a store typed from the values they produce. These examples use a browser app that serves a text file at `/assets/briefing.txt`.

**`text-loaders.mjs`**

```js
export const textLoaders = {
	txt: {
		async load(url) {
			const response = await fetch(url);
			if (!response.ok) {
				throw new Error(`Failed to load ${url} (${response.status})`);
			}

			return response.text();
		}
	}
};
```

**`load-briefing.mjs`**

```js
import { AssetManager } from '@dark-star/assets';
import { textLoaders } from './text-loaders.mjs';

const assets = new AssetManager();
const text = assets.addLoaders(textLoaders);
const ids = assets.register({ briefing: '/assets/briefing.txt' });

await assets.load(ids.briefing);
console.log(text.get(ids.briefing));
```

Pass a base URL to `new AssetManager(baseURL)` to resolve relative paths against a specific location.

### Generated assets

Define a reusable descriptor with `assetType()` and install a loader on each manager that uses it. The loader can return a value or a promise.

```js
import { AssetManager, assetType } from '@dark-star/assets';

const Ramp = assetType('terrain/ramp');
const slope = Ramp({ length: 64, rise: 8 });

const assets = new AssetManager();
const ramps = assets.addLoader(Ramp, {
	load({ length, rise }) {
		return Float32Array.from({ length: length + 1 }, (_, x) => x * rise / length);
	}
});

const ids = await assets.preload({ slope });
const heights = ramps.get(ids.slope);
```

Reuse a descriptor to share its ID within a manager. The [asset guide](https://ana73l.github.io/dark-star/guides/assets/#asset-descriptors) covers typed dependencies and shared lifetimes.

Descriptor loaders can maintain an index by asset ID with `onChange(id, value)`. The manager calls it synchronously when publishing a current load and passes `undefined` on removal, before disposal. A cancelled load never enters the index.

### ECS plugin

Add `AssetsPlugin` to your world builder to register the `Assets` resource. Resource factories can install loaders or register the game's asset paths. Store the returned IDs in a resource so systems can read them.

**`bootstrap.mjs`**

```js
import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { Startup, system, createWorld, read, resource, write } from '@dark-star/ecs';
import { textLoaders } from './text-loaders.mjs';

const TextAssets = resource(
	[Assets],
	(assets) => assets.addLoaders(textLoaders),
	{ conflictsWith: (other, access) => Assets.conflictsWith(other, access) }
);

const GameAssetIds = resource([Assets], (assets) =>
	assets.register({ levels: { briefing: '/assets/briefing.txt' } })
);

const loadLevels = system([write(Assets), read(GameAssetIds)], async (assets, ids) => {
	await assets.preload(ids.levels);
});

export default () =>
	createWorld()
		.addPlugin(AssetsPlugin)
		.registerResource(TextAssets)
		.registerResource(GameAssetIds)
		.registerSystem(loadLevels, Startup);
```

Systems can declare `read(TextAssets)` and `read(GameAssetIds)`, then call `text.get(ids.levels.briefing)`. The conflict declaration lets the scheduler account for writes to `Assets` when a system reads the store. The manager and decoded values live on the main thread. ECS workers can use asset IDs stored in `u32` components.

## Asset manager

| Method | Use |
| --- | --- |
| `addLoaders(loaders)` | Register loaders by extension and get a typed store for their values. |
| `addLoader(type, loader)` | Register a descriptor loader and get its typed store. |
| `register(paths)` | Return the same keys and groups as the supplied `AssetPaths`, with each URL or descriptor replaced by its ID. |
| `preload(paths)` | Register a group of URLs and descriptors, load them and return their IDs. |
| `load(id)`, `preload(selection)` | Load an individual asset, a group from the registered IDs, or a list of selections. |
| `status(id)` | Read the asset's current `AssetStatus`. |
| `unload(id)` | Release a value and keep its ID available for a later load. |
| `dispose()` | Close the manager and release loaded values. A `using` scope also disposes the manager on exit. |

Paths that resolve to the same URL share an ID and a loaded value. A loader can provide `dispose(value)` to release resources it owns. The ECS world disposes its asset manager when it shuts down.

## Documentation

- [Assets guide](https://ana73l.github.io/dark-star/guides/assets/)
- [Renderer integrations](https://ana73l.github.io/dark-star/guides/assets/renderers/)
- [Assets plugin](https://ana73l.github.io/dark-star/plugins/assets/)
- [API Reference](https://ana73l.github.io/dark-star/api/dark-star/assets/)

## License

[Apache-2.0](./LICENSE)
