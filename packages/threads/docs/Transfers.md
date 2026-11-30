# Buffer transfers

Sending a large audio buffer to a worker normally copies its bytes. If the worker can take ownership, send the typed array as an argument and include its `ArrayBuffer` in the transfer list passed to `call()`. The worker can transfer that same buffer back with `transfer(value, transferList)` after processing the samples.

## Normalize an audio buffer in place

To bring a recording to full scale, the worker computes the normalization factor and updates the samples in the received buffer. The caller transfers that buffer to the worker and receives it back with the normalized samples.

<!-- language-tabs -->

#### JavaScript

**`audio.worker.mjs`**

```js
import { expose, transfer } from '@dark-star/threads';

export default expose({
	normalize(samples) {
		let peak = 0;
		for (const sample of samples) {
			peak = Math.max(peak, Math.abs(sample));
		}

		if (peak > 0) {
			for (let index = 0; index < samples.length; index++) {
				samples[index] /= peak;
			}
		}

		return transfer(samples, [samples.buffer]);
	}
});
```

**`audio.mjs`**

```js
import { ThreadHandle } from '@dark-star/threads';

const thread = new ThreadHandle(new URL('./audio.worker.mjs', import.meta.url));

export const normalizeAudio = (samples) => thread.call('normalize', [samples], [samples.buffer]);

const normalized = await normalizeAudio(new Float32Array([0.25, -0.5]));
console.log(normalized); // Float32Array [0.5, -1]
```

#### TypeScript

**`audio.worker.mts`**

```ts
import { expose, transfer } from '@dark-star/threads';

export default expose({
	normalize(samples: Float32Array<ArrayBuffer>) {
		let peak = 0;
		for (const sample of samples) {
			peak = Math.max(peak, Math.abs(sample));
		}

		if (peak > 0) {
			for (let index = 0; index < samples.length; index++) {
				samples[index] /= peak;
			}
		}

		return transfer(samples, [samples.buffer]);
	}
});
```

**`audio.mts`**

```ts
import { ThreadHandle } from '@dark-star/threads';

const thread = new ThreadHandle(new URL('./audio.worker.mjs', import.meta.url));

export const normalizeAudio = async (samples: Float32Array<ArrayBuffer>) => {
	const normalized = await thread.call('normalize', [samples], [samples.buffer]);
	return normalized as Float32Array<ArrayBuffer>;
};

const normalized = await normalizeAudio(new Float32Array([0.25, -0.5]));
console.log(normalized[0], normalized[1]); // 0.5 -1
```

<!-- /language-tabs -->

Once the worker receives the buffer, the original array can no longer read those bytes. Use the array returned by the worker to access the samples.

## Work with transferred data

Plan ownership for the entire call. A sender loses access when a buffer moves, and the receiving thread needs to transfer it again if the caller should regain access.

- **Send.** Include the typed array in the argument list and its buffer in the transfer list. The sender gives up access to the buffer.
- **Return.** Put the result in `transfer()` on the worker side. The call resolves with the returned value.
- **Pool calls.** Use one transferable buffer per destination. For a broadcast, supply separate transfer lists indexed by worker.

Use [a dedicated worker](ThreadHandle.md) when the same thread should retain state between calls.
