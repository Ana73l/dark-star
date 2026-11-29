# Glossary

## Summary

Common terms used across the threads package.

## API usage

```ts
import { ThreadHandle } from '@dark-star/threads';

const thread = new ThreadHandle(new URL('./worker.ts', import.meta.url), { type: 'module' });
await thread.call('work');
thread.terminate();
```

```js
import { ThreadHandle } from '@dark-star/threads';

const thread = new ThreadHandle(new URL('./worker.js', import.meta.url), { type: 'module' });
await thread.call('work');
thread.terminate();
```

## Architecture

The glossary uses the message protocol terms defined in `message.ts` and the scheduling model defined by `ThreadPool`.

## Terms

- **ThreadHandle**: A single worker handle that exposes an async RPC surface.
- **ThreadPool**: A collection of `ThreadHandle` instances scheduled with a FIFO queue.
- **ThreadRequest**: Request payload `{ id, method, args }` sent to a worker.
- **ThreadResponse**: Response payload `{ id, ok, value | error }` returned to the caller.
- **ThreadError**: Serialized error shape with `message`, `name`, and `stack`.
- **Transfer list**: Array of transferable values passed to `postMessage`.
- **Barrier**: `all()` call state that blocks queue processing until all workers finish.
- **Worker API**: The object passed to `expose`, containing callable methods.

## Gotchas / Performance

- Terms such as `ThreadHandle` and `ThreadPool` are runtime abstractions, not OS threads.
- Transfer lists detach buffers; do not reuse them after transfer.

## Related links

- [ThreadHandle](ThreadHandle.md)
- [ThreadPool](ThreadPool.md)
- [Architecture](Architecture.md)
- [Errors](Errors.md)
