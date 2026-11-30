# Errors and cleanup

A terrain request can fail because the tile size is invalid or because the worker stopped running. Method errors affect the individual call, while a worker failure interrupts all outstanding calls on that worker.

## Method errors

A terrain generator can report an invalid tile size by throwing or rejecting from the exposed method. The caller's promise rejects with an `Error` that preserves the name, message, and stack when available, and the worker remains available.

## Worker failures

A worker crash can leave several requests without results. Their promises reject and `ThreadHandle.onError()` handlers run. In a pool, `respawn: true` starts a fresh worker with the original construction settings, while `respawn: false` closes the pool after a failure.

## Cleanup

When a scene closes, decide whether its pending jobs should finish before the workers stop. Termination interrupts outstanding work, so await an idle pool first if the results are still needed.

- **Dedicated workers.** Call `thread.terminate()` or `thread.dispose()` when finished. The handle rejects outstanding calls and stops accepting new ones. A runtime failure also closes the handle.
- **Worker pools.** Call `pool.terminate()` or `pool.dispose()` to stop all workers. Active and queued calls reject, and calls to `waitForIdle()` finish. To finish existing jobs before closing, stop submitting new ones and await `pool.waitForIdle()` first.
- **Scope-based disposal.** `ThreadHandle` and `ThreadPool` support `using` through `Symbol.dispose`.
