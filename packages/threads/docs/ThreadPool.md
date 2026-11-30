# Worker pools

Several terrain tiles can be generated independently when they all have the right settings. A worker pool loads the same module on several workers and hands queued requests to available workers, so one tile can start while another is still being built.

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

Tile generation times can vary, so the pool assigns calls from its queue as workers become free. Each worker runs one call at a time. Calls start in submission order and can finish in a different order. The `ThreadPool` constructor takes the same arguments as `createThreadPool()`.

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

Changing the terrain scale requires updating every worker, because each worker keeps its own settings. Use `all()` to apply the change before queued tiles start.

- **Scheduling.** `all()` waits for the pool to become idle, then calls the method on every worker. Queued calls resume once the broadcast settles.
- **Arguments.** Pass one array for all workers or a function that receives each zero-based worker index. Optional transfer lists use the same indices.
- **Results.** The promise resolves with results in worker order. If one call fails, `all()` rejects after the other calls settle.

A normal `.api` call changes only the worker that receives it. See [Errors and cleanup](Errors.md) for worker failures and shutdown.
