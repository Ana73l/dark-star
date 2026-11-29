# @dark-star/web-worker

Runtime-agnostic worker utilities for Node.js, browsers, and Deno-compatible environments.

This module exposes a small worker abstraction that normalizes the shared surface
between browser workers and Node.js `worker_threads`. It also provides a helper
to install a WorkerGlobalScope-like API inside Node.js workers.

## Install

```bash
pnpm add @dark-star/web-worker
```
```bash
npm i @dark-star/web-worker
```

## Usage

### Create a worker (runtime-selected)

```ts
import { createWorker } from '@dark-star/web-worker';

const worker = createWorker(new URL('./worker.js', import.meta.url));

worker.postMessage({ type: 'start' });
worker.onMessage((message) => {
    console.log(message);
});
```

### Create a worker with explicit runtime classes

```ts
import { WebWorker, NodeWorker } from '@dark-star/web-worker';

const browserWorker = WebWorker.create(new URL('./worker.js', import.meta.url));
const nodeWorker = NodeWorker.create(new URL('./worker.js', import.meta.url));
```

### Enable WorkerGlobalScope-like APIs in Node.js workers

```ts
import { ensureWorkerScope } from '@dark-star/web-worker';

ensureWorkerScope();

onmessage = (event) => {
    postMessage({ ok: true, value: event.data });
};
```
