# Runtime setup

Point the worker at a module that calls `expose()`. In `new URL('./terrain.worker.mjs', import.meta.url)`, the path is relative to the file that starts the worker. It must point to a file the runtime can execute.

## Select the worker entry

| Runtime | Setup |
| --- | --- |
| Node.js | Run the caller as an ES module and point it at an executable worker module. Put Node-specific constructor options in `options.node`. |
| Deno | Pass the worker module URL. Supply Deno-specific worker options in `options.deno` when the worker needs them. |
| Browser | Serve a worker module with imports the browser can resolve. When bundling the worker separately, pass the emitted entry URL. |

With TypeScript, compile the `.mts` examples to `.mjs` before running them. A runtime or bundler that loads TypeScript directly can use a TypeScript entry point instead.

## Set options for a worker

Use the same `ThreadHandle` class and `createThreadPool()` factory across runtimes. A pool passes its worker options to each worker. The following settings work in both JavaScript and TypeScript and use the module from the [dedicated worker example](ThreadHandle.md).

```js
import { ThreadHandle } from '@dark-star/threads';

const thread = new ThreadHandle(new URL('./terrain.worker.mjs', import.meta.url), {
	name: 'terrain',
	type: 'module',
});

const heights = await thread.api.buildTile(0, 0, 512);
if (heights instanceof Float32Array) {
	console.log(heights.length); // 262144
}
```

Read the [worker options table](../../web-worker/docs/runtime.md#worker-options) for platform-specific settings and [Errors and cleanup](Errors.md) for worker lifetime.
