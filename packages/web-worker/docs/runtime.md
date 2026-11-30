# Runtime and lifecycle

A background task needs an entry script the runtime can load. Pass its location to `createWorker()`, using a URL such as `new URL('./worker.mjs', import.meta.url)` to resolve it relative to the caller. The factory also accepts a string or an object whose `toString()` returns the location.

## Worker options

A worker may need a recognizable name, a particular script type, or platform settings such as Deno permissions. Supply those values through the worker options.

| Option | Purpose |
| --- | --- |
| `name` | Labels the worker. |
| `type` | Selects `'module'` or `'classic'` for the Web Worker adapter. The default is `'module'`. |
| `deno` | Passes native Deno worker options. |
| `node` | Passes native Node.js Worker options. A nested `name` takes precedence. |

See [Deno worker options](https://docs.deno.com/runtime/reference/web_platform_apis/#specifying-worker-permissions) and [Node.js Worker options](https://nodejs.org/api/worker_threads.html#new-workerfilename-options).

The factory selects the platform adapter. Call `WebWorker.create()` or `NodeWorker.create()` when a caller needs a specific adapter.

## Handle failures

Starting a worker can fail immediately, while errors in its script may arrive after the handle is available. Handle construction and runtime failures at the boundary where each occurs.

- **Construction.** Worker creation is synchronous. The factory throws if it cannot construct the worker.
- **Runtime.** Register `worker.onError(handler)` to receive worker runtime errors as values of type `unknown`.
- **Exit.** The Node.js adapter exposes `worker.onExit(handler)` for the exit code. Use the optional method when sharing the same code across runtimes.

See [the messaging example](messaging.md) for where to register handlers.

## Cleanup

When a caller no longer needs background work, wait for any replies the application still needs and call `worker.terminate()` from the code that owns the handle.
