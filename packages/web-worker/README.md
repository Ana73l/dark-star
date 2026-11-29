# @dark-star/web-worker

`@dark-star/web-worker` starts workers and exchanges messages through one cross-runtime API.

- **One interface across runtimes.** Use the same worker handle and worker-side scope in browsers, Deno, and Node.js.
- **Direct messaging.** Send custom payloads and transfer `ArrayBuffer` ownership with an optional transfer list.
- **No runtime dependencies.** Install the package on its own.

For remote method calls or worker pools, see [`@dark-star/threads`](https://github.com/Ana73l/dark-star/blob/master/packages/threads/README.md).

## Table of contents

- [Installation](#installation)
- [Example](#example)
- [API](#api)
    - [Creating a worker](#creating-a-worker)
    - [Worker options](#worker-options)
    - [Worker handle](#worker-handle)
    - [Worker scope](#worker-scope)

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

```ts
declare function createWorker(source: WorkerSource, options?: WorkerOptions): WorkerHandle;
```

- **Script source.** Pass a string, [`URL`](https://developer.mozilla.org/en-US/docs/Web/API/URL), or object whose `toString()` returns the script location.
- **Runtime selection.** Use `createWorker()` to select an adapter automatically or call `WebWorker.create()` or `NodeWorker.create()` directly.
- **Construction failures.** The factory throws synchronously if it cannot create the worker.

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

```ts
declare function ensureWorkerScope(): WorkerScope | undefined;
```

Call `ensureWorkerScope()` inside a worker to get its messaging scope. On the main thread it returns `undefined`.

| Member                               | Description                                                   |
| ------------------------------------ | ------------------------------------------------------------- |
| `postMessage(message, transfer?)`    | Sends a message to the caller with an optional transfer list. |
| `onmessage`                          | Handler property for incoming message events.                 |
| `onerror`                            | Handler property for worker error events.                     |
| `addEventListener(type, handler)`    | Registers a handler for an event type.                        |
| `removeEventListener(type, handler)` | Removes a registered handler.                                 |
| `dispatchEvent(event)`               | Delivers an event to its handlers on the worker scope.        |
