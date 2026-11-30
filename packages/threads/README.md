# @dark-star/threads

Run functions on a single worker or a pool in browsers, Node.js, and Deno. Await the results, get typed method calls in TypeScript, and transfer large buffers when needed.

## Installation

```sh
npm install @dark-star/threads
```

```sh
pnpm add @dark-star/threads
```

## Example

Count samples above a threshold on a dedicated worker.

**`wave.worker.mjs`**

```js
import { expose } from '@dark-star/threads';

export default expose({
	countAboveThreshold(threshold = 0.95) {
		let count = 0;
		for (let index = 0; index < 1_000_000; index++) {
			if (Math.sin(index / 64) > threshold) {
				count++;
			}
		}
		return count;
	},
});
```

**`wave.mjs`**

```js
import { ThreadHandle } from '@dark-star/threads';

const thread = new ThreadHandle(new URL('./wave.worker.mjs', import.meta.url));
console.log(await thread.api.countAboveThreshold());
```

## Documentation

- [Threads guide](https://ana73l.github.io/dark-star/guides/threads/)
- [API Reference](https://ana73l.github.io/dark-star/api/dark-star/threads/)
