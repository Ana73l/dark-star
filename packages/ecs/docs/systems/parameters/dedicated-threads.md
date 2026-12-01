# Dedicated threads

A **dedicated thread parameter** gives a system a handle to one registered worker. Use it for work with its own API, such as generating a terrain tile, while the ECS scheduler continues to manage systems and query jobs.

## Call a worker method

The [terrain worker](../../../../threads/docs/ThreadHandle.md#generate-a-terrain-tile) exposes `buildTile(originX, originY, size)`, which returns an array of heights. The system asks for the origin tile once and saves it in a cache. When configuring the world, pass `TerrainWorker` to `registerThread()` and `TerrainTiles` to `registerResource()`.

<!-- language-tabs -->

#### JavaScript

```js
import { resource, system, thread, write } from '@dark-star/ecs';

const TerrainWorker = thread(new URL('./terrain.worker.mjs', import.meta.url));
const TerrainTiles = resource(() => new Map());

const prepareOriginTile = system([TerrainWorker, write(TerrainTiles)], async (terrain, tiles) => {
	if (!tiles.has('0,0')) {
		const heights = await terrain.api.buildTile(0, 0, 256);
		tiles.set('0,0', heights);
	}
});
```

#### TypeScript

```ts
import { resource, system, thread, write } from '@dark-star/ecs';

type TerrainApi = typeof import('./terrain.worker.mjs').default;
const TerrainWorker = thread<TerrainApi>(new URL('./terrain.worker.mjs', import.meta.url));
const TerrainTiles = resource(() => new Map<string, Float32Array>());

const prepareOriginTile = system([TerrainWorker, write(TerrainTiles)], async (terrain, tiles) => {
	if (!tiles.has('0,0')) {
		const heights = await terrain.api.buildTile(0, 0, 256);
		tiles.set('0,0', heights);
	}
});
```

<!-- /language-tabs -->

The system callback runs on main and the exposed method runs on the dedicated worker. Await the call's promise so systems ordered after this one can read the cached result. The world starts registered dedicated threads separately from the ECS workers configured with `useThreads()`. See [Configure the builder](../../world.md#configure-the-builder).
