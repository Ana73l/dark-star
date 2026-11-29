# Threading and workers

Multi-threaded execution is built on @dark-star/threads.

- `useThreads(count, bootstrapPath)` starts an ECS worker pool when shared memory is available. Pass the URL of the module that default exports your configured `createWorld()` builder. Main and workers build from the same registrations.
- The package resolves its worker entry relative to its installed files. In a browser deployment, serve the worker entry and resolve its imports in the worker build.
- Parallel systems are split into shards and executed across workers.
- ECS workers use `SharedArrayBuffer` for world storage. Browsers require cross-origin isolation. Without shared memory, the world uses one thread and `ArrayBuffer`.

Worker notes:
- Workers mirror registry metadata via sync payloads.
- Main publishes structural changes to tables and relays resource deltas from any thread. Workers can update shared resource storage under the resource's concurrency rules.
- An unexpected worker error or a reported exit stops the ECS pool. The active tick rejects, and the world can be disposed. Rebuild the world to start a fresh pool.
