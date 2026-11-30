# @dark-star/web-worker

Start workers and exchange messages through one interface in browsers, Node.js, and Deno. Choose what each message carries and use transfer lists to move buffers.

## Installation

```sh
npm install @dark-star/web-worker
```

```sh
pnpm add @dark-star/web-worker
```

## Example

Generate a terrain heightmap on a worker.

**`terrain.mjs`**

```js
import { createWorker } from '@dark-star/web-worker';

const worker = createWorker(new URL('./terrain.worker.mjs', import.meta.url));
worker.onMessage((heights) => {
	console.log('Heightmap ready', heights);
});
```

**`terrain.worker.mjs`**

```js
import { ensureWorkerScope } from '@dark-star/web-worker';

const size = 2048;
const heights = new Float32Array(size * size);
for (let index = 0; index < heights.length; index++) {
	const column = (index % size) / 64;
	const row = Math.floor(index / size) / 64;
	heights[index] = 20 * Math.sin(column) * Math.cos(row) + 8 * Math.sin((column + row) / 3);
}

ensureWorkerScope()
	?.postMessage(heights, [heights.buffer]);
```

## Documentation

- [Web Worker guide](https://ana73l.github.io/dark-star/guides/web-worker/)
- [API Reference](https://ana73l.github.io/dark-star/api/dark-star/web-worker/)

For remote method calls and pools, see [`@dark-star/threads`](https://www.npmjs.com/package/@dark-star/threads).
