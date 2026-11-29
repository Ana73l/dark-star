# @dark-star/web-worker

`@dark-star/web-worker` provides a common worker interface for browsers, Deno, and Node.js.

For remote method calls or worker pools, see [`@dark-star/threads`](../threads/README.md).

## Installation

```sh
npm install @dark-star/web-worker
```

```sh
pnpm add @dark-star/web-worker
```

## Example

Generate a 2048 × 2048 heightmap for game terrain on a worker.

**`terrain.mjs`**

```js
import { createWorker } from '@dark-star/web-worker';

const worker = createWorker(new URL('./terrain.worker.mjs', import.meta.url));
worker.onMessage((heightmap) => {
    console.log('Heightmap ready', heightmap);
    worker.terminate();
});
```

**`terrain.worker.mjs`**

```js
import { ensureWorkerScope } from '@dark-star/web-worker';

const scope = ensureWorkerScope();

const size = 2048;
const heights = new Float32Array(size * size);
for (let index = 0; index < heights.length; index++) {
    const column = (index % size) / 64;
    const row = Math.floor(index / size) / 64;
    heights[index] = 20 * Math.sin(column) * Math.cos(row) + 8 * Math.sin((column + row) / 3);
}

scope.postMessage({ size, heights }, [heights.buffer]);
```

## API

### Creating a worker

Start a worker with `createWorker(source, options?)`. Pass the script location as a string, [`URL`](https://developer.mozilla.org/en-US/docs/Web/API/URL), or object with `toString()`. The call returns a `WorkerHandle` or throws synchronously.

To select an adapter directly, use `WebWorker.create()` or `NodeWorker.create()`.

### Worker options

| Option | Description                                                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `name` | Name used to identify the worker.                                                                                                           |
| `type` | `'module'` or `'classic'` for the Web Worker adapter. Defaults to `'module'`.                                                               |
| `deno` | [Native Deno worker options](https://docs.deno.com/runtime/reference/web_platform_apis/#specifying-worker-permissions).                     |
| `node` | [Native Node.js worker options](https://nodejs.org/api/worker_threads.html#new-workerfilename-options). The nested `name` takes precedence. |

### Worker handle

| Method                            | Description                                                                       |
| --------------------------------- | --------------------------------------------------------------------------------- |
| `postMessage(message, transfer?)` | Sends a message with an optional transfer list.                                   |
| `onMessage(handler)`              | Registers a handler that receives each message payload from the worker.           |
| `onError(handler)`                | Registers a handler that receives runtime errors as `unknown` values.             |
| `onExit?(handler)`                | Registers a handler for the worker's exit code. Available on the Node.js adapter. |
| `terminate()`                     | Requests worker shutdown.                                                         |

### Worker scope

`ensureWorkerScope()` returns a messaging scope inside a worker and `undefined` on the main thread.

The scope provides `postMessage(message, transfer?)` to send replies, `onmessage` and `onerror` handler properties, and the `addEventListener()`, `removeEventListener()`, and `dispatchEvent()` methods.
