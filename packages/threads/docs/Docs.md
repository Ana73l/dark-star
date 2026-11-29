# Threads Documentation

## Summary

`@dark-star/threads` provides a small RPC layer on top of workers plus a simple thread pool. It exposes worker functions as async methods and handles request tracking, responses, errors, and transfer lists.

## Getting Started

- [Quickstart](Quickstart.md)
- [Single worker vs pool](ThreadHandle.md)

## Manuals

- [ThreadHandle](ThreadHandle.md)
- [ThreadPool](ThreadPool.md)
- [Expose](Expose.md)
- [Transfers](Transfers.md)
- [Errors](Errors.md)
- [Runtime](Runtime.md)

## FAQ / Glossary

- [Glossary](Glossary.md)
- [FAQ](FAQ.md)

## API usage

```ts
import { ThreadHandle, expose } from '@dark-star/threads';

// worker.ts
const api = {
	add: (a: number, b: number): number => {
		return a + b;
	}
};

export default expose(api);

// main.ts
const thread = new ThreadHandle<typeof import('./worker').default>(
	new URL('./worker.ts', import.meta.url),
	{ type: 'module' }
);
const sum = await thread.api.add(1, 2);
thread.terminate();
```

```js
import { ThreadHandle, expose } from '@dark-star/threads';

// worker.js
const api = {
	add: (a, b) => {
		return a + b;
	}
};

export default expose(api);

// main.js
const thread = new ThreadHandle(new URL('./worker.js', import.meta.url), { type: 'module' });
const sum = await thread.api.add(1, 2);
thread.terminate();
```

## Architecture

The library sends `{ id, method, args }` requests and receives `{ id, ok, value | error }` responses. `ThreadHandle` tracks pending calls by id. `ThreadPool` schedules work using a FIFO queue and one in-flight request per worker. See [Architecture](Architecture.md) for the full protocol and scheduling details.

## Gotchas / Performance

- Use transfer lists for large buffers to avoid copies.
- Use a pool when there is parallelizable work; a single handle is best for serialized tasks.
- Worker startup has a cost, so keep handles/pools alive when used frequently.

## Related links

- [Quickstart](Quickstart.md)
- [ThreadHandle](ThreadHandle.md)
- [ThreadPool](ThreadPool.md)
- [Expose](Expose.md)
- [Transfers](Transfers.md)
- [Errors](Errors.md)
- [Runtime](Runtime.md)
- [Architecture](Architecture.md)
- [Glossary](Glossary.md)
- [FAQ](FAQ.md)
- [@dark-star/web-worker](../../web-worker/README.md)
- [@dark-star/web-worker docs](../../web-worker/docs/Docs.md)
- [@dark-star/ecs](../../ecs/README.md)
- [@dark-star/ecs docs](../../ecs/docs/Docs.md)
