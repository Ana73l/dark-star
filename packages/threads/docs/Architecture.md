# Architecture

## Summary

The threads package layers a request/response protocol on top of workers, then adds a FIFO scheduler for multi-worker pools.

## API usage

```ts
import { ThreadHandle } from '@dark-star/threads';

const thread = new ThreadHandle(new URL('./worker.ts', import.meta.url), { type: 'module' });
const value = await thread.call('work', [1, 2]);
```

```js
import { ThreadHandle } from '@dark-star/threads';

const thread = new ThreadHandle(new URL('./worker.js', import.meta.url), { type: 'module' });
const value = await thread.call('work', [1, 2]);
```

## Architecture

### Message protocol

Requests and responses use a stable shape:

- `ThreadRequest`: `{ id, method, args }`
- `ThreadResponse`: `{ id, ok, value | error }`
- `ThreadError`: `{ message, name?, stack? }`

### Call lifecycle

1) The caller invokes `thread.call` or `thread.api.method`.
2) A `ThreadRequest` is sent to the worker.
3) `expose` locates the handler and invokes it with `this` bound to the API object.
4) The worker responds with `ok: true` and `value`, or `ok: false` and `error`.
5) The caller resolves or rejects the pending promise.

### Proxy behavior

`createApiProxy` turns property access into async calls and caches callables. It blocks `then`, `catch`, and `finally` so the proxy cannot be treated as a Promise.

### Thread pool scheduling

- Each worker handles one call at a time.
- The pool takes turns assigning work to idle workers.
- When all workers are busy, calls wait in the order they were submitted.
- `all()` waits for the pool to finish its current work, calls every worker, and holds new work until those calls finish.

## Gotchas / Performance

- A large number of outstanding calls increases memory usage for pending promises.
- `all()` pauses queue processing while the barrier is active.
- Use transfer lists for large buffers to minimize copying overhead.

## Related links

- [ThreadHandle](ThreadHandle.md)
- [ThreadPool](ThreadPool.md)
- [Expose](Expose.md)
- [Transfers](Transfers.md)
- [Errors](Errors.md)
- [Runtime](Runtime.md)
- [@dark-star/web-worker](../../web-worker/README.md)
