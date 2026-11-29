# Quickstart

## Summary

Quickstart covers the two primary entry points: a single worker via `ThreadHandle` and a pooled setup via `ThreadPool`.

## API usage

### Single worker (ThreadHandle)

`worker.ts`

```ts
import { expose } from '@dark-star/threads';

const api = {
	add: (a: number, b: number): number => {
		return a + b;
	},
	sub: (a: number, b: number): number => {
		return a - b;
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

const sum = await thread.api.add(2, 3);
const diff = await thread.api.sub(10, 4);

thread.terminate();
```

`worker.js`

```js
import { expose } from '@dark-star/threads';

const api = {
	add: (a, b) => {
		return a + b;
	},
	sub: (a, b) => {
		return a - b;
	}
};

export default expose(api);
```

`main.js`

```js
import { ThreadHandle } from '@dark-star/threads';

const run = async () => {
	const thread = new ThreadHandle(
		new URL('./worker.js', import.meta.url),
		{ type: 'module' }
	);

	const sum = await thread.api.add(2, 3);
	const diff = await thread.api.sub(10, 4);

	thread.terminate();
};

run();
```

### Thread pool (ThreadPool)

`main.ts`

```ts
import { createThreadPool } from '@dark-star/threads';

const pool = createThreadPool<typeof import('./worker').default>(
	new URL('./worker.ts', import.meta.url),
	{ type: 'module' },
	{ threadCount: 4 }
);

const jobs: Array<Promise<number>> = [];
for (let i = 0; i < 8; i++) {
	jobs.push(pool.api.add(i, i + 1));
}

await Promise.all(jobs);
await pool.waitForIdle();

pool.terminate();
```

`main.js`

```js
import { createThreadPool } from '@dark-star/threads';

const run = async () => {
	const pool = createThreadPool(
		new URL('./worker.js', import.meta.url),
		{ type: 'module' },
		{ threadCount: 4 }
	);

	const jobs = [];
	for (let i = 0; i < 8; i++) {
		jobs.push(pool.api.add(i, i + 1));
	}

	await Promise.all(jobs);
	await pool.waitForIdle();

	pool.terminate();
};

run();
```

## Architecture

`ThreadHandle` sends `{ id, method, args }` requests to a worker and resolves the corresponding `{ id, ok, value | error }` response. `ThreadPool` wraps multiple handles and schedules calls using a FIFO queue, dispatching one in-flight request per worker.

## Gotchas / Performance

- Worker startup has a cost. Reuse a handle or pool for repeated work.
- Use transfer lists for large buffers to avoid extra copies.
- `all()` acts as a barrier and blocks the pool queue until every worker returns.

## Related links

- [ThreadHandle](ThreadHandle.md)
- [ThreadPool](ThreadPool.md)
- [Expose](Expose.md)
- [Transfers](Transfers.md)
- [Runtime](Runtime.md)
- [Architecture](Architecture.md)
- [@dark-star/web-worker](../../web-worker/README.md)
- [@dark-star/ecs](../../ecs/README.md)
