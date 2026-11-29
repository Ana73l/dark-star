# @dark-star/threads

`@dark-star/threads` runs exposed functions on a dedicated worker or a worker pool.

- **Typed async calls.** Expose functions with `expose()` and call them through `.api`.
- **Cross-runtime pools.** Run independent jobs in parallel in browsers, Deno, and Node.js.
- **Transfers and disposal.** Transfer buffers in either direction and release workers with `using` or `dispose()`.

For direct control over worker messages, see [`@dark-star/web-worker`](https://github.com/Ana73l/dark-star/blob/master/packages/web-worker/README.md).

## Table of contents

- [Installation](#installation)
- [Examples](#examples)
    - [Call a dedicated worker](#call-a-dedicated-worker)
    - [Distribute tiles across a pool](#distribute-tiles-across-a-pool)
    - [Transfer an audio buffer](#transfer-an-audio-buffer)
- [API](#api)
    - [Exposing worker methods](#exposing-worker-methods)
    - [Worker source and options](#worker-source-and-options)
    - [ThreadHandle](#threadhandle)
    - [ThreadPool](#threadpool)
        - [Broadcast with `all()`](#broadcast-with-all)
    - [Errors and cleanup](#errors-and-cleanup)

## Installation

```sh
npm install @dark-star/threads
```

```sh
pnpm add @dark-star/threads
```

## Examples

Point worker URLs at emitted `.mjs` files or at TypeScript entry points supported by the runtime or bundler.

### Call a dedicated worker

Generate a terrain tile on a worker. Each worker has its own elevation scale.

<details open>
<summary>JavaScript</summary>

**`terrain.worker.mjs`**

```js
import { expose } from '@dark-star/threads';

class TerrainGenerator {
	#elevationScale = 20;

	setElevationScale(scale) {
		this.#elevationScale = scale;
	}

	buildTile(originX, originY, size) {
		const heights = new Float32Array(size * size);
		for (let index = 0; index < heights.length; index++) {
			const x = (originX + (index % size)) / 64;
			const y = (originY + Math.floor(index / size)) / 64;
			heights[index] = this.#elevationScale * Math.sin(x) * Math.cos(y);
		}

		return heights;
	}
}

export default expose(new TerrainGenerator());
```

**`terrain.mjs`**

```js
import { ThreadHandle } from '@dark-star/threads';

const thread = new ThreadHandle(new URL('./terrain.worker.mjs', import.meta.url));

try {
	const heights = await thread.api.buildTile(0, 0, 1024);
	console.log(heights.length); // 1048576
} finally {
	thread.terminate();
}
```

</details>

<details>
<summary>TypeScript</summary>

**`terrain.worker.mts`**

```ts
import { expose } from '@dark-star/threads';

class TerrainGenerator {
	#elevationScale = 20;

	public setElevationScale(scale: number): void {
		this.#elevationScale = scale;
	}

	public buildTile(originX: number, originY: number, size: number): Float32Array {
		const heights = new Float32Array(size * size);
		for (let index = 0; index < heights.length; index++) {
			const x = (originX + (index % size)) / 64;
			const y = (originY + Math.floor(index / size)) / 64;
			heights[index] = this.#elevationScale * Math.sin(x) * Math.cos(y);
		}

		return heights;
	}
}

export default expose(new TerrainGenerator());
```

**`terrain.mts`**

```ts
import { ThreadHandle } from '@dark-star/threads';

type TerrainApi = typeof import('./terrain.worker.mjs').default;
const thread = new ThreadHandle<TerrainApi>(new URL('./terrain.worker.mjs', import.meta.url));

try {
	const heights = await thread.api.buildTile(0, 0, 1024);
	console.log(heights.length); // 1048576
} finally {
	thread.terminate();
}
```

</details>

### Distribute tiles across a pool

The pool reuses the terrain worker to build eight adjacent tiles. `all()` sets the elevation scale on every worker before the tiles are submitted.

<details open>
<summary>JavaScript</summary>

**`terrain-pool.mjs`**

```js
import { createThreadPool } from '@dark-star/threads';

const pool = createThreadPool(
	new URL('./terrain.worker.mjs', import.meta.url),
	{ name: 'terrain' },
	{ threadCount: 4, respawn: false }
);

try {
	await pool.all('setElevationScale', [32]);
	const size = 512;
	const tiles = await Promise.all(
		Array.from({ length: 8 }, (_, column) => pool.api.buildTile(column * size, 0, size))
	);
	console.log(tiles.length); // 8
} finally {
	pool.terminate();
}
```

</details>

<details>
<summary>TypeScript</summary>

**`terrain-pool.mts`**

```ts
import { createThreadPool } from '@dark-star/threads';

type TerrainApi = typeof import('./terrain.worker.mjs').default;
const pool = createThreadPool<TerrainApi>(
	new URL('./terrain.worker.mjs', import.meta.url),
	{ name: 'terrain' },
	{ threadCount: 4, respawn: false }
);

try {
	await pool.all('setElevationScale', [32]);
	const size = 512;
	const tiles = await Promise.all(
		Array.from({ length: 8 }, (_, column) => pool.api.buildTile(column * size, 0, size))
	);
	console.log(tiles.length); // 8
} finally {
	pool.terminate();
}
```

</details>

### Transfer an audio buffer

Normalize a recording so its loudest sample reaches full scale. `normalizeAudio()` transfers ownership of the input buffer and returns the normalized samples.

<details open>
<summary>JavaScript</summary>

**`audio.worker.mjs`**

```js
import { expose, transfer } from '@dark-star/threads';

export default expose({
	normalize(samples) {
		let peak = 0;
		for (const sample of samples) {
			peak = Math.max(peak, Math.abs(sample));
		}

		if (peak > 0) {
			for (let index = 0; index < samples.length; index++) {
				samples[index] /= peak;
			}
		}

		return transfer(samples, [samples.buffer]);
	}
});
```

**`audio.mjs`**

```js
import { ThreadHandle } from '@dark-star/threads';

export const normalizeAudio = async (samples) => {
	const thread = new ThreadHandle(new URL('./audio.worker.mjs', import.meta.url));

	try {
		return await thread.call('normalize', [samples], [samples.buffer]);
	} finally {
		thread.terminate();
	}
};
```

</details>

<details>
<summary>TypeScript</summary>

**`audio.worker.mts`**

```ts
import { expose, transfer } from '@dark-star/threads';

export default expose({
	normalize(samples: Float32Array<ArrayBuffer>) {
		let peak = 0;
		for (const sample of samples) {
			peak = Math.max(peak, Math.abs(sample));
		}

		if (peak > 0) {
			for (let index = 0; index < samples.length; index++) {
				samples[index] /= peak;
			}
		}

		return transfer(samples, [samples.buffer]);
	}
});
```

**`audio.mts`**

```ts
import { ThreadHandle } from '@dark-star/threads';

export const normalizeAudio = async (samples: Float32Array<ArrayBuffer>) => {
	const thread = new ThreadHandle(new URL('./audio.worker.mjs', import.meta.url));

	try {
		const normalized = await thread.call('normalize', [samples], [samples.buffer]);
		return normalized as Float32Array<ArrayBuffer>;
	} finally {
		thread.terminate();
	}
};
```

</details>

The transfer detaches the original buffer and its views. Use the returned array to access the samples.

## API

### Exposing worker methods

```ts
declare function expose<T extends object>(api: T): ExposedThreadApi<T>;
declare function transfer<T>(value: T, transferList: readonly unknown[]): TransferableResult<T>;
```

- **Worker methods.** Call `expose()` with an object or class instance inside the worker. Class methods retain their `this` binding. The caller awaits both sync and async methods.
- **TypeScript.** Use `export default expose(...)` in the worker and `typeof import('./worker.mjs').default` in the caller to derive its API type without a runtime import.
- **Arguments.** Calls use structured cloning. Pass a transfer list to `call()` to move ownership of an argument buffer to the worker.
- **Results.** Return `transfer(value, transferList)` to transfer objects back. The caller receives `value`. Use that value's type for the caller's `.api` method, or use `call()` and type the result as in the TypeScript audio example.

### Worker source and options

`ThreadSource` accepts a script location as a string, [`URL`](https://developer.mozilla.org/en-US/docs/Web/API/URL), or object with `toString()`. `ThreadOptions` uses the [web-worker options](https://github.com/Ana73l/dark-star/blob/master/packages/web-worker/README.md#worker-options). A pool uses the same source and options for each worker.

### ThreadHandle

```ts
declare class ThreadHandle<TApi extends Record<string, unknown> = ThreadApi> {
	constructor(source: ThreadSource, options?: ThreadOptions);
}
```

A handle starts one worker and can have several calls in flight. Await calls in sequence when they depend on each other's results or changes to worker state.

| Member                           | Description                                                                                                           |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `api`                            | Typed worker methods. Each call returns a promise for the method result.                                              |
| `call(method, args?, transfer?)` | Calls a named method with an array of positional arguments and an optional transfer list. Returns `Promise<unknown>`. |
| `onError(handler)`               | Registers a handler for worker runtime failures.                                                                      |
| `terminate()` / `dispose()`      | Stops the worker and rejects outstanding calls.                                                                       |
| `source` / `options`             | Read-only construction settings.                                                                                      |

### ThreadPool

```ts
declare function createThreadPool<TApi extends Record<string, unknown>>(
	source: ThreadSource,
	options?: ThreadOptions,
	poolOptions?: ThreadPoolOptions
): ThreadPool<TApi>;
```

The `ThreadPool` constructor takes the same arguments. Each worker handles one call at a time. Queued calls start in submission order and can finish in a different order.

| Pool option   | Default | Description                                                      |
| ------------- | ------- | ---------------------------------------------------------------- |
| `threadCount` | `1`     | Number of workers. Pass a positive integer.                      |
| `respawn`     | `true`  | Controls [recovery after a worker failure](#errors-and-cleanup). |

| Member                                   | Description                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------ |
| `api` / `call(method, args?, transfer?)` | Same call interface as `ThreadHandle`. Each call runs on one available worker. |
| `waitForIdle()`                          | Resolves when there are no active calls or queued jobs.                        |
| `isIdle()` / `isBusy()`                  | Check whether the pool has active or queued work.                              |
| `threads` / `busy` / `free`              | Total, active, and available worker counts.                                    |
| `queueLength`                            | Number of calls waiting for a worker.                                          |
| `isTerminated`                           | Whether the pool has stopped accepting calls.                                  |
| `terminate()` / `dispose()`              | Stops all workers, rejects active and queued calls, and releases idle waiters. |

#### Broadcast with `all()`

```ts
all(
	method: string,
	args?: unknown[] | ((workerIndex: number) => unknown[]),
	transferLists?: ReadonlyArray<readonly unknown[] | undefined>
): Promise<unknown[]>;
```

- **Scheduling.** `all()` waits for the pool to become idle, then calls the method on every worker. Queued calls resume once the broadcast settles.
- **Arguments.** Pass one array for all workers or a function that receives each zero-based worker index. Optional transfer lists use the same indices.
- **Results.** The promise resolves with results in worker order. If one call fails, `all()` rejects after the other calls settle.

### Errors and cleanup

- **Method errors.** A failed method call rejects with an `Error`. Its message, name, and stack come from the worker when available. The worker stays available for later calls.
- **Worker failures.** Outstanding calls on the failed worker reject and `ThreadHandle.onError()` handlers run. A pool with `respawn: true` replaces the worker with a fresh instance. `respawn: false` shuts down the pool.
- **Disposal.** Use `terminate()` or `dispose()` when finished. Both `ThreadHandle` and `ThreadPool` support `using` through `Symbol.dispose`.
