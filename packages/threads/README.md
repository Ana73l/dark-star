# @dark-star/threads

Tiny worker RPC + thread pool for running functions in Web Workers and Node worker_threads.

Highlights:
- Expose worker functions and call them like local async methods
- Single worker (`ThreadHandle`) and pooled workers (`ThreadPool`)
- Transfer lists for zero-copy request payloads and responses
- Errors propagate with message/name/stack

## Table of Contents

- [Why / When to use](#why--when-to-use)
- [Installation](#installation)
- [Runtime support](#runtime-support)
- [Quick Start](#quick-start)
  - [Single worker](#single-worker)
  - [Thread pool](#thread-pool)
- [Docs](#docs)
- [Core concepts](#core-concepts)
- [API reference](#api-reference)
- [Transfer lists](#transfer-lists)
- [Error handling](#error-handling)
- [Runtime notes](#runtime-notes)
- [FAQ](#faq)
- [Related packages](#related-packages)
- [Development](#development)
- [Security](#security)
- [License](#license)

## Why / When to use

Workers solve the "main thread is blocked" problem, but raw worker APIs are low-level:
manual request tracking, custom message formats, and error handling in every file.

This library wraps that plumbing into a small, predictable RPC layer:

- A single call style from the main thread (`thread.api.method(...)`)
- A single declaration style in the worker (`expose({ ... })`)
- A pool for parallelizing independent work without hand-rolled schedulers

Use it for CPU-bound tasks, large array processing, parsing, or any workload
that benefits from off-thread execution.

Non-goals:
- Not a distributed compute system
- Not a cross-machine job scheduler
- Not a security boundary (workers run your code)

## Installation

```bash
pnpm add @dark-star/threads
```
```bash
npm i @dark-star/threads
```
```bash
yarn add @dark-star/threads
```
```bash
bun add @dark-star/threads
```

## Runtime support

- Browser: Web Workers
- Node.js: worker_threads
- Deno: workers
- Electron: browser or Node integration (depending on context)

If the runtime has no worker API, worker creation fails fast.

## Quick Start

### Single worker

`worker.ts`

```ts
import { expose } from '@dark-star/threads';

const api = {
	add: (a: number, b: number): number => a + b,
	sub: (a: number, b: number): number => a - b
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

const result = await thread.api.add(2, 3);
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

	const result = await thread.api.add(2, 3);
	thread.terminate();
};

run();
```

### Thread pool

```ts
import { createThreadPool } from '@dark-star/threads';

const pool = createThreadPool<typeof import('./worker').default>(
	new URL('./worker.ts', import.meta.url),
	{ type: 'module' },
	{ threadCount: 4 }
);

const jobs = [];
for (let i = 0; i < 10; i++) {
	jobs.push(pool.api.add(i, i + 1));
}

await Promise.all(jobs);
await pool.waitForIdle();
pool.terminate();
```

```js
import { createThreadPool } from '@dark-star/threads';

const run = async () => {
	const pool = createThreadPool(
		new URL('./worker.js', import.meta.url),
		{ type: 'module' },
		{ threadCount: 4 }
	);

	const jobs = [];
	for (let i = 0; i < 10; i++) {
		jobs.push(pool.api.add(i, i + 1));
	}

	await Promise.all(jobs);
	await pool.waitForIdle();
	pool.terminate();
};

run();
```

## Docs

See [`docs/Docs.md`](docs/Docs.md) for the full documentation index, manuals, and architecture notes.

## Core concepts

**Worker API exposure**  
The worker receives `{ id, method, args }` requests and responds with
`{ id, ok, value | error }`. Method names are matched by string keys.

**ThreadHandle**  
One worker. Calls are concurrent and resolved by request id. The `.api` proxy
turns method calls into worker requests.

**ThreadPool**  
Many workers. Each worker processes one job at a time, with a FIFO queue for
overflow. `all()` acts as a barrier: it waits for idle, dispatches to every
worker, and blocks the queue until all calls complete.

## API reference

### `expose(api)`

Registers a worker API and handles incoming requests.

```ts
export const expose: <T extends object>(api: T) => RemoveNeverKeys<PickFunctions<T>>;
```

Notes:
- Supports sync and async handlers.
- Prototype/class methods work (`this` is preserved).
- Unknown methods return an error response.

### `class ThreadHandle<TApi>`

Represents a single worker. 

```ts
new ThreadHandle<TApi>(source: ThreadSource, options?: ThreadOptions)
```

Members:
- `api`: proxy that maps `api.method(...args)` to worker calls
- `call(method, args?, transfer?)`: explicit call by name
- `terminate()`: terminates the worker and rejects pending calls
- `dispose()` / `[Symbol.dispose]()` call `terminate()`
- `onError(handler)`: subscribe to worker errors

### `class ThreadPool<TApi>`

Pool of workers with a FIFO queue.

```ts
new ThreadPool<TApi>(source: ThreadSource, options?: ThreadOptions, poolOptions?: ThreadPoolOptions)
createThreadPool<TApi>(source, options?, poolOptions?)
```

Pool options:
- `threadCount`: number of workers (default: 1)
- `respawn`: restart workers on error (default: true)

Members:
- `api`: proxy that schedules calls on the pool
- `call(method, args?, transfer?)`
- `all(method, args?, transferLists?)`: barrier call across all workers
- `waitForIdle()`: resolves when queue is empty and all workers are idle
- `terminate()` / `dispose()` / `[Symbol.dispose]()`
- `threads`, `busy`, `free`, `queueLength`

### Message helpers

The following are exported for custom integrations:

- `ThreadRequest`, `ThreadResponse`
- `isThreadRequest`, `isThreadResponse`
- `serializeError`, `deserializeError`

## Transfer lists

For large buffers, pass transfer lists to avoid copies:

```ts
const buffer = new ArrayBuffer(1024);
await thread.call('process', [buffer], [buffer]);
```

Transfers are also supported in responses. Use `transfer` in a worker handler:

```ts
import { expose, transfer } from '@dark-star/threads';

expose({
	buildBuffer: () => {
		const buffer = new ArrayBuffer(1024);
		return transfer(buffer, [buffer]);
	}
});
```

Transferred buffers are detached on the sender side.

## Error handling

Errors thrown in a worker are serialized and rethrown on the main thread:

```ts
// worker.ts
expose({
	fail: () => {
		throw new Error('boom');
	}
});

// main.ts
await thread.api.fail(); // throws Error('boom')
```

Unknown method names also reject with an error.

## Runtime notes

- Use `type: 'module'` for module workers.
- When referencing a worker file in TS, use the compiled `.js` path in
  production builds.
- The runtime worker implementation comes from `@dark-star/web-worker`.

## FAQ

**DataCloneError: Failed to execute 'postMessage'**  
The payload includes a non-serializable value. Pass only structured-clone
compatible data or use transferables.

**Unknown method**  
The worker did not expose that method name. Check the object passed to `expose`.

**Thread terminated / Thread pool terminated**  
Pending calls are rejected when a worker or pool is terminated.

**How many threads should I use?**  
In browsers, a common default is `navigator.hardwareConcurrency - 1`.
In Node, match the number of physical cores minus one, then measure.

## Related packages

- [`@dark-star/web-worker`](../web-worker/README.md)
- [`@dark-star/ecs`](../ecs/README.md)

## Development

```bash
pnpm install
pnpm exec vitest run packages/threads/tests
```

## Security

Report security issues via GitHub Security Advisories if the repository
has them enabled, or open a private issue with reproduction steps.

## License

Apache-2.0. See the repository root `LICENSE` file.
