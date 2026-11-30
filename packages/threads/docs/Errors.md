# Errors and cleanup

## Method errors

If an exposed method throws or rejects, the call rejects with an `Error`. Its name, message, and stack are preserved when available. The worker stays available for later calls.

## Worker failures

If a worker crashes, its unfinished calls reject and `ThreadHandle.onError()` handlers run. In a pool, `respawn: true` starts a fresh worker with the original settings. With `respawn: false`, the pool closes when a worker fails.

## Cleanup

- **Dedicated workers.** Call `thread.terminate()` or `thread.dispose()` when finished. The handle rejects outstanding calls and stops accepting new ones. A runtime failure also closes the handle.
- **Worker pools.** Call `pool.terminate()` or `pool.dispose()` to stop all workers. Active and queued calls reject, and calls to `waitForIdle()` finish. To finish existing jobs before closing, stop submitting new ones and await `pool.waitForIdle()` first.
- **Scope-based disposal.** `ThreadHandle` and `ThreadPool` support `using` through `Symbol.dispose`.
