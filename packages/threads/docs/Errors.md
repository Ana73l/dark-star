# Errors

## Summary

Errors thrown inside workers are serialized into a `ThreadError` payload and rethrown on the caller side. Unknown method names and malformed responses also surface as errors.

## API usage

### TypeScript

`worker.ts`

```ts
import { expose } from '@dark-star/threads';

const api = {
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
	{ type: 'module' }
);

try {
	await thread.api.fail();
} catch (error) {
	console.error(error);
}

thread.terminate();
```

### JavaScript

```js
import { ThreadHandle } from '@dark-star/threads';

const run = async () => {
	const thread = new ThreadHandle(
		new URL('./worker.js', import.meta.url),
		{ type: 'module' }
	);

	try {
		await thread.api.fail();
	} catch (error) {
		console.error(error);
	}

	thread.terminate();
};

run();
```

## Architecture

- `serializeError` captures `message`, plus `name` and `stack` when available.
- Responses are marked `{ ok: false, error }` for failures.
- `ThreadHandle` deserializes errors and rejects pending promises with an `Error` instance.
- Unknown method names return an error response from `expose`.

## Gotchas / Performance

- Worker errors reject all pending calls and mark the handle as terminated.
- `ThreadHandle.onError` handlers run after pending calls are rejected.
- Errors thrown inside `onError` handlers are ignored.

## Related links

- [ThreadHandle](ThreadHandle.md)
- [ThreadPool](ThreadPool.md)
- [Expose](Expose.md)
- [Transfers](Transfers.md)
- [Runtime](Runtime.md)
- [Architecture](Architecture.md)
- [@dark-star/web-worker](../../web-worker/README.md)
