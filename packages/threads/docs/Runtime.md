# Runtime

## Summary

`@dark-star/threads` is runtime agnostic. It uses `@dark-star/web-worker` to create a worker handle in browsers, Node.js, and environments that provide a Worker global (including Deno and Electron renderer).

## API usage

### TypeScript

```ts
import { ThreadHandle } from '@dark-star/threads';

const thread = new ThreadHandle(
	new URL('./worker.ts', import.meta.url),
	{
		type: 'module',
		name: 'physics',
		node: {
			workerData: { seed: 1 }
		}
	}
);
```

### JavaScript

```js
import { ThreadHandle } from '@dark-star/threads';

const thread = new ThreadHandle(
	new URL('./worker.js', import.meta.url),
	{
		type: 'module',
		name: 'physics'
	}
);
```

## Architecture

`createWorker` selects a runtime-specific implementation:

- Browser runtimes use `globalThis.Worker`.
- Node.js uses `worker_threads.Worker`.
- Deno and Electron renderer use the Worker global when available.

`expose` must run inside the worker scope and communicates via `postMessage`.

## Gotchas / Performance

- Use `type: 'module'` for ESM workers.
- In Node.js, pass `node` options to control worker_threads behavior.
- In Deno, ensure worker permissions are granted.
- In Electron, the runtime differs between main and renderer processes.

## Related links

- [Quickstart](Quickstart.md)
- [ThreadHandle](ThreadHandle.md)
- [ThreadPool](ThreadPool.md)
- [Expose](Expose.md)
- [Architecture](Architecture.md)
- [@dark-star/web-worker](../../web-worker/README.md)
- [@dark-star/web-worker docs](../../web-worker/docs/Docs.md)
