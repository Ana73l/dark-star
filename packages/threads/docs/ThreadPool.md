# Worker pools

A pool runs independent calls on workers that load the same module. Submit several calls together so idle workers can take jobs immediately.

## Distribute terrain tiles across a pool

The pool reuses the [terrain worker module](ThreadHandle.md#generate-a-terrain-tile) to build eight adjacent tiles. `all()` sets the elevation scale on every worker before the tiles are submitted.

<!-- language-tabs -->

#### JavaScript

**`terrain-pool.mjs`**

```js
import { createThreadPool } from '@dark-star/threads';

const pool = createThreadPool(
	new URL('./terrain.worker.mjs', import.meta.url),
	{ name: 'terrain' },
	{ threadCount: 4, respawn: false }
);

await pool.all('setElevationScale', [32]);
const size = 512;
const tiles = await Promise.all(
	Array.from({ length: 8 }, (_, column) => pool.api.buildTile(column * size, 0, size))
);
console.log(tiles.length); // 8
```

#### TypeScript

**`terrain-pool.mts`**

```ts
import { createThreadPool } from '@dark-star/threads';

type TerrainApi = typeof import('./terrain.worker.mjs').default;
const pool = createThreadPool<TerrainApi>(
	new URL('./terrain.worker.mjs', import.meta.url),
	{ name: 'terrain' },
	{ threadCount: 4, respawn: false }
);

await pool.all('setElevationScale', [32]);
const size = 512;
const tiles = await Promise.all(
	Array.from({ length: 8 }, (_, column) => pool.api.buildTile(column * size, 0, size))
);
console.log(tiles.length); // 8
```

<!-- /language-tabs -->

## Schedule jobs and inspect the queue

The `ThreadPool` constructor takes the same arguments. Each worker handles one call at a time. Queued calls start in submission order and can finish in a different order.

| Pool option   | Default | Description                                         |
| ------------- | ------- | --------------------------------------------------- |
| `threadCount` | `1`     | Number of workers. Pass a positive integer.          |
| `respawn`     | `true`  | Controls [recovery after a worker failure](Errors.md#worker-failures). |

| Member                                   | Description                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------ |
| `api` / `call(method, args?, transfer?)` | Same call interface as `ThreadHandle`. Each call runs on one available worker. |
| `waitForIdle()`                          | Resolves when there are no active calls or queued jobs.                        |
| `isIdle()` / `isBusy()`                  | Check whether the pool has active or queued work.                              |
| `threads` / `busy` / `free`              | Total, active, and available worker counts.                                    |
| `queueLength`                            | Number of calls waiting for a worker.                                          |

## Broadcast with `all()`

- **Scheduling.** `all()` waits for the pool to become idle, then calls the method on every worker. Queued calls resume once the broadcast settles.
- **Arguments.** Pass one array for all workers or a function that receives each zero-based worker index. Optional transfer lists use the same indices.
- **Results.** The promise resolves with results in worker order. If one call fails, `all()` rejects after the other calls settle.

Each worker has its own settings. A normal `.api` call changes only the worker that receives it. In the terrain example, await `all()` so every worker uses the new elevation scale before any tile starts. See [Errors and cleanup](Errors.md) for worker failures and shutdown.
