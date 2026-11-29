# FAQ

## Summary

Answers to common questions about worker RPC, pools, and runtime behavior.

## API usage

```ts
import { ThreadHandle } from '@dark-star/threads';

const thread = new ThreadHandle(new URL('./worker.ts', import.meta.url), { type: 'module' });
const value = await thread.api.work();
thread.terminate();
```

```js
import { ThreadHandle } from '@dark-star/threads';

const run = async () => {
	const thread = new ThreadHandle(new URL('./worker.js', import.meta.url), { type: 'module' });
	const value = await thread.api.work();
	thread.terminate();
};

run();
```

## Architecture

Most FAQ items relate to the request/response protocol and the scheduling model described in [Architecture](Architecture.md).

## FAQ

**Why do I get `DataCloneError`?**
The payload contains a non-serializable value. Only structured clone values or transferables are supported.

**Why does a call never resolve?**
The worker might not be running, the method name might not be exposed, or the worker may have crashed. Verify the worker script path and the object passed to `expose`.

**What happens when a worker crashes?**
`ThreadHandle` rejects all pending calls and marks the handle as terminated. A `ThreadPool` can respawn workers when `respawn` is enabled.

**Should I use a pool or a single handle?**
Use `ThreadHandle` for serialized work or single long-running tasks. Use `ThreadPool` for parallelizable work.

**How many threads should I use?**
Start with `navigator.hardwareConcurrency - 1` in browsers or the number of physical cores minus one in Node.js, then measure.

**Can I share memory?**
Yes. `SharedArrayBuffer` can be passed as an argument. It is shared, not transferred.

**Can I call class methods with `this`?**
Yes. `expose` binds methods to the API object, so `this` refers to the instance.

## Gotchas / Performance

- Spawning workers can be expensive; reuse pools when possible.
- `all()` acts as a barrier and blocks the queue until all workers return.

## Related links

- [ThreadHandle](ThreadHandle.md)
- [ThreadPool](ThreadPool.md)
- [Transfers](Transfers.md)
- [Errors](Errors.md)
- [Runtime](Runtime.md)
- [Architecture](Architecture.md)
