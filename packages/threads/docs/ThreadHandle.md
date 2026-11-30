# Dedicated workers

A terrain generator can keep its elevation scale in a worker and reuse it for each tile. A `ThreadHandle` connects the caller to that one worker, so a configuration call changes the state later calls can read.

## Generate a terrain tile

Set the elevation scale before requesting the tile so the generator uses it for the height values.

<!-- language-tabs -->

#### JavaScript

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

await thread.api.setElevationScale(32);
const heights = await thread.api.buildTile(0, 0, 1024);
console.log(heights.length); // 1048576
```

#### TypeScript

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

await thread.api.setElevationScale(32);
const heights = await thread.api.buildTile(0, 0, 1024);
console.log(heights.length); // 1048576
```

<!-- /language-tabs -->

## Expose and call methods

The terrain generator reads its settings through `this`, so `expose()` binds each method to the object or instance that provides it. The caller receives a promise for the result whether the method itself is synchronous or asynchronous.

A handle starts one worker and can have several calls in flight. Await calls in sequence when they depend on each other's results or changes to worker state.

| Member                           | Description                                                                                                           |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `api`                            | Typed worker methods. Each call returns a promise for the method result.                                              |
| `call(method, args?, transfer?)` | Calls a named method with an array of positional arguments and an optional transfer list. Returns `Promise<unknown>`. |
| `onError(handler)`               | Registers a handler for worker runtime failures.                                                                      |
| `source` / `options`             | Read-only construction settings.                                                                                      |

See [Buffer transfers](Transfers.md) for large arrays and [Worker pools](ThreadPool.md) for running several jobs at once.
