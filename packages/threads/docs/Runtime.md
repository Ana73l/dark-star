# Runtime setup

A terrain worker needs a module it can load independently of the caller. Point the caller at the executable entry with `new URL('./terrain.worker.mjs', import.meta.url)`. The worker calls `expose()` when that module starts.

## Select the worker entry

The worker entry must be executable by the chosen runtime. In a browser build, it also needs imports the browser can resolve from the served URL.

| Runtime | Setup |
| --- | --- |
| Node.js | Run the caller as an ES module and point it at an executable worker module. Put Node-specific constructor options in `options.node`. |
| Deno | Pass the worker module URL. Supply Deno-specific worker options in `options.deno` when the worker needs them. |
| Browser | Serve a worker module with imports the browser can resolve. When bundling the worker separately, pass the emitted entry URL. |

With TypeScript, compile the `.mts` examples to `.mjs` before running them. A runtime or bundler that loads TypeScript directly can use a TypeScript entry point instead.

## Set options for a worker

An application can use the same `ThreadHandle` and `createThreadPool()` calls across runtimes while setting options for a particular platform. A pool passes its worker options to each worker. The [dedicated worker example's module](ThreadHandle.md) works with these settings in JavaScript and TypeScript.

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
