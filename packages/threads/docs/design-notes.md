# Threads Design Notes

## Response transfers

The worker-side `expose` helper supports returning a transfer wrapper to
transfer ownership of buffers back to the caller without extra copies.

Example:

```ts
import { expose, transfer } from '@dark-star/threads';

expose({
	buildBuffer: () => {
		const buffer = new ArrayBuffer(1024);
		return transfer(buffer, [buffer]);
	}
});
```

The wrapper is forwarded by `expose` as a `postMessage` transfer list so the
sender relinquishes ownership and the receiver gets a zero-copy buffer.

## Cancellation protocol

Planned addition:

- Extend `ThreadHandle.call` and `ThreadPool.call` to accept
  `{ signal?: AbortSignal, timeoutMs?: number }`.
- Register cancellation tokens in the pending map.
- When a call is aborted or times out:
  - Reject the promise immediately.
  - Send a cancellation message to the worker with the request id.

Worker-side handling should be best-effort. If a handler is already running
and cannot be interrupted, it may complete and the response should be ignored.

## Backpressure strategy

Planned addition:

- Add `maxQueueLength` to `ThreadPoolOptions`.
- Default strategy: reject the newest call when the queue is full.
- Optional strategy: drop oldest (useful for streaming or metrics workloads).

This prevents unbounded memory usage during bursts.

## Worker health and respawn

Planned addition:

- Track per-handle health and last error.
- Remove failed handles from the scheduler.
- Optional `respawn` policy:
  - `maxRestarts`
  - `restartDelayMs` (with exponential backoff)

If the pool is degraded, expose it via read-only health metrics.

## Observability hooks

Planned addition:

```ts
type ThreadPoolHooks = {
	onEnqueue?: (method: string) => void;
	onDispatch?: (method: string, handleIndex: number) => void;
	onComplete?: (method: string, durationMs: number) => void;
	onError?: (method: string, error: unknown) => void;
};
```

These hooks provide lightweight visibility without coupling to a logging
framework. Hooks should remain optional to keep hot paths lean.
