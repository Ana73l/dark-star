# ThreadHandle

## Summary

`ThreadHandle` represents a single worker with an async RPC surface. It sends method calls to the worker, tracks outstanding requests, and resolves results when responses arrive.

## API usage

### TypeScript

`worker.ts`

```ts
import { expose } from '@dark-star/threads';

const api = {
	add: (a: number, b: number): number => {
		return a + b;
	},
	fail: (): never => {
		throw new Error('boom');
	}
};

export default expose(api);
```

`main.ts`

```ts
import { ThreadHandle } from '@dark-star/threads';

const thread = new ThreadHandle<typeof import('./worker').default>(
	new URL('./worker.ts', import.meta.url),
	{ type: 'module', name: 'math-worker' }
);

const sum = await thread.api.add(1, 2);

try {
	await thread.call('fail');
} catch (error) {
	console.error(error);
}

thread.onError((error) => {
	console.error('worker error', error);
});

thread.terminate();
```

### JavaScript

`main.js`

```js
import { ThreadHandle } from '@dark-star/threads';

const run = async () => {
	const thread = new ThreadHandle(
		new URL('./worker.js', import.meta.url),
		{ type: 'module', name: 'math-worker' }
	);

	const sum = await thread.api.add(1, 2);
	console.log(sum);

	thread.terminate();
};

run();
```

### Transfer list call

```ts
const buffer = new ArrayBuffer(1024);
const result = await thread.call('process', [buffer], [buffer]);
```

## Architecture

- Each call is wrapped in a `ThreadRequest` message: `{ id, method, args }`.
- Requests are tracked in a pending map keyed by id.
- When a `ThreadResponse` arrives, the matching promise resolves or rejects.
- Errors are deserialized and rethrown on the caller side.

## Gotchas / Performance

- `ThreadHandle.call` throws if the handle is terminated.
- Errors emitted by the worker reject all pending calls and mark the handle as terminated.
- Use a pool (`ThreadPool`) when work should be parallelized across multiple workers.
- Use transfer lists for large buffers to reduce copying.

## Related links

- [ThreadPool](ThreadPool.md)
- [Expose](Expose.md)
- [Transfers](Transfers.md)
- [Errors](Errors.md)
- [Runtime](Runtime.md)
- [Architecture](Architecture.md)
- [@dark-star/web-worker](../../web-worker/README.md)
