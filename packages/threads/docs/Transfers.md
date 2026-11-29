# Transfers

## Summary

Transfers let large buffers move between threads without copying. Use transfer lists on requests and the `transfer(...)` helper for responses.

## API usage

### TypeScript

`worker.ts`

```ts
import { expose, transfer } from '@dark-star/threads';

const api = {
	process: (buffer: ArrayBuffer): ArrayBuffer => {
		const view = new Uint8Array(buffer);
		for (let i = 0; i < view.length; i++) {
			view[i] = view[i] ^ 0xff;
		}
		return transfer(buffer, [buffer]);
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

const buffer = new ArrayBuffer(1024);
const result = await thread.call('process', [buffer], [buffer]);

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

	const buffer = new ArrayBuffer(1024);
	const result = await thread.call('process', [buffer], [buffer]);

	thread.terminate();
};

run();
```

## Architecture

Transfers are forwarded to the platform `postMessage` call. When a value is transferred, ownership moves to the receiver, and the sender sees a detached buffer.

## Gotchas / Performance

- Transferred buffers are detached on the sender side.
- Only transferable values are allowed in transfer lists (ArrayBuffer, MessagePort, etc).
- `SharedArrayBuffer` is not transferable; it is shared by design.

## Related links

- [Expose](Expose.md)
- [ThreadHandle](ThreadHandle.md)
- [ThreadPool](ThreadPool.md)
- [Errors](Errors.md)
- [Runtime](Runtime.md)
- [Architecture](Architecture.md)
- [@dark-star/web-worker](../../web-worker/README.md)
