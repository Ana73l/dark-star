# ThreadPool

## Summary

`ThreadPool` manages multiple workers and schedules calls using a FIFO queue. Each worker processes one request at a time; excess work is queued until a worker is free.

## API usage

### TypeScript

`worker.ts`

```ts
import { expose } from '@dark-star/threads';

const api = {
	mul: (a: number, b: number): number => {
		return a * b;
	}
};

export default expose(api);
```

`main.ts`

```ts
import { createThreadPool } from '@dark-star/threads';

const pool = createThreadPool<typeof import('./worker').default>(
	new URL('./worker.ts', import.meta.url),
	{ type: 'module' },
	{ threadCount: 4, respawn: true }
);

const results = await Promise.all([
	pool.api.mul(2, 3),
	pool.api.mul(3, 4),
	pool.api.mul(4, 5)
]);

const all = await pool.all('mul', [2, 2]);

await pool.waitForIdle();
pool.terminate();
```

### JavaScript

```js
import { createThreadPool } from '@dark-star/threads';

const run = async () => {
	const pool = createThreadPool(
		new URL('./worker.js', import.meta.url),
		{ type: 'module' },
		{ threadCount: 4 }
	);

	const results = await Promise.all([
		pool.api.mul(2, 3),
		pool.api.mul(3, 4),
		pool.api.mul(4, 5)
	]);

	await pool.waitForIdle();
	pool.terminate();
};

run();
```

## Architecture

- The pool owns `ThreadHandle` instances.
- A `busy` bitmap tracks which workers are in-flight.
- Calls are enqueued when all workers are busy, then dispatched FIFO.
- `all()` waits for idle, sends one call per worker, and blocks the queue until all calls complete.

## Gotchas / Performance

- `threadCount` must be greater than zero.
- `all()` results are ordered by worker index, not by completion time.
- When `respawn` is `false`, a worker error leaves that slot unusable until the pool is recreated.
- `waitForIdle` resolves only when the queue is empty and no worker is busy.

## Related links

- [ThreadHandle](ThreadHandle.md)
- [Expose](Expose.md)
- [Transfers](Transfers.md)
- [Errors](Errors.md)
- [Runtime](Runtime.md)
- [Architecture](Architecture.md)
- [@dark-star/web-worker](../../web-worker/README.md)
