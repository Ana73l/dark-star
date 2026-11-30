# Send and receive messages

Use `createWorker()` in the caller and `ensureWorkerScope()` in the worker module. Each side calls `postMessage()` to send data to the other. Install the reply handler before sending a request.

## Generate a terrain heightmap

The caller requests a grid with 2,048 samples per side. The worker computes the heights and returns the `Float32Array`, transferring its buffer to the caller. Both modules use the same code in JavaScript and TypeScript. Compile `.mts` sources to the `.mjs` files shown here.

**`terrain.mjs`**

```js
import { createWorker } from '@dark-star/web-worker';

const worker = createWorker(new URL('./terrain.worker.mjs', import.meta.url));

worker.onMessage((heights) => {
	if (heights instanceof Float32Array) {
		console.log(heights.length); // 4194304
	}
});
worker.onError(console.error);
worker.postMessage(2048);
```

**`terrain.worker.mjs`**

```js
import { ensureWorkerScope } from '@dark-star/web-worker';

const scope = ensureWorkerScope();
if (scope === undefined) {
	throw new Error('Run this module in a worker');
}

scope.onmessage = ({ data: size }) => {
	if (typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > 2048) {
		throw new Error('Expected a whole-number grid size from 1 to 2048');
	}
	const heights = new Float32Array(size * size);
	for (let index = 0; index < heights.length; index++) {
		const column = (index % size) / 64;
		const row = Math.floor(index / size) / 64;
		heights[index] = 20 * Math.sin(column) * Math.cos(row) + 8 * Math.sin((column + row) / 3);
	}
	scope.postMessage(heights, [heights.buffer]);
};
```

## Transfer a buffer

The runtime normally copies the data in a message. To pass a buffer without copying its bytes, include the array or buffer in the message and put the `ArrayBuffer` in the transfer list. After the transfer, only the receiver can use the bytes. On the sender, the buffer is **detached**.

## Handle messages on each side

| Side | Receive | Send |
| --- | --- | --- |
| Caller | `worker.onMessage(handler)` receives the payload. | `worker.postMessage(payload, transferList?)` sends a request or notification. |
| Worker | `scope.onmessage` receives an event with a `data` property. | `scope.postMessage(payload, transferList?)` sends a reply or notification. |

The worker scope supports `addEventListener()` and `removeEventListener()` for multiple worker-side listeners. `ensureWorkerScope()` returns `undefined` on the main thread. For worker errors and lifetime management, see [Runtime and lifecycle](runtime.md).
