# Runtime and lifecycle

Call `createWorker(source, options?)` with the location of the worker script. Use a URL, a string, or an object whose `toString()` returns the location. Use `new URL('./worker.mjs', import.meta.url)` when the worker lives next to the file that starts it.

## Worker options

| Option | Purpose |
| --- | --- |
| `name` | Labels the worker. |
| `type` | Selects `'module'` or `'classic'` for the Web Worker adapter. The default is `'module'`. |
| `deno` | Passes native Deno worker options. |
| `node` | Passes native Node.js Worker options. A nested `name` takes precedence. |

See [Deno worker options](https://docs.deno.com/runtime/reference/web_platform_apis/#specifying-worker-permissions) and [Node.js Worker options](https://nodejs.org/api/worker_threads.html#new-workerfilename-options).

The factory selects the platform adapter. Call `WebWorker.create()` or `NodeWorker.create()` when a caller needs a specific adapter.

## Handle failures

- **Construction.** Worker creation is synchronous. The factory throws if it cannot construct the worker.
- **Runtime.** Register `worker.onError(handler)` to receive worker runtime errors. The handler receives an `unknown` value.
- **Exit.** The Node.js adapter exposes `worker.onExit(handler)` for the exit code. Use the optional method when sharing the same code across runtimes.

See [the messaging example](messaging.md) for where to register handlers.

## Cleanup

Call `worker.terminate()` from the code that owns the handle when the worker is finished. Wait for any replies the application still needs before requesting termination.
