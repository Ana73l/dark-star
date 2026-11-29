# Expose

## Summary

`expose` registers a worker-side API. It listens for thread requests, invokes matching methods, and posts back responses. Only function properties are exposed, including prototype methods.

## API usage

### TypeScript (object literal)

`worker.ts`

```ts
import { expose } from '@dark-star/threads';

const api = {
	add: (a: number, b: number): number => {
		return a + b;
	},
	encode: (input: Uint8Array): Uint8Array => {
		const output = new Uint8Array(input.length);
		for (let i = 0; i < input.length; i++) {
			output[i] = input[i] ^ 0x5a;
		}
		return output;
	}
};

export default expose(api);
```

### TypeScript (class instance)

```ts
import { expose } from '@dark-star/threads';

class Counter {
	#count = 0;

	inc(): number {
		this.#count += 1;
		return this.#count;
	}
}

export default expose(new Counter());
```

### JavaScript

```js
import { expose } from '@dark-star/threads';

const api = {
	add: (a, b) => {
		return a + b;
	}
};

export default expose(api);
```

## Architecture

- The worker listens for `ThreadRequest` messages.
- Methods are collected from the API object and its prototype chain.
- Each request calls `handler.apply(api, args)` so `this` refers to the API instance.
- Errors are serialized and returned as `{ ok: false, error }` responses.

## Gotchas / Performance

- `expose` must run inside a worker scope; it throws in non-worker runtimes.
- Non-function properties are ignored and are not visible to callers.
- Unknown method names return an error response.

## Related links

- [ThreadHandle](ThreadHandle.md)
- [ThreadPool](ThreadPool.md)
- [Transfers](Transfers.md)
- [Errors](Errors.md)
- [Runtime](Runtime.md)
- [Architecture](Architecture.md)
- [@dark-star/web-worker](../../web-worker/README.md)
