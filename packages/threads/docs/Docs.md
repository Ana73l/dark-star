# Running tasks on workers

A game can generate terrain on a worker while the main thread handles input. With `@dark-star/threads`, `expose()` makes worker functions callable from another thread. The caller can request a tile and await its result through the same interface used for other worker tasks.

## Install

Add the threads package to the application and its worker entry modules so both ends can use the same call interface.

```sh
npm install @dark-star/threads
```

```sh
pnpm add @dark-star/threads
```

## Choose how to run the work

Choose a dedicated worker when calls share state, such as a terrain generator's settings. Use a pool when separate calls can run on whichever worker is available.

| Start here | Use it for |
| --- | --- |
| [Dedicated worker](ThreadHandle.md) | Keep state in one worker, or run stages of a computation on the same worker. |
| [Worker pool](ThreadPool.md) | Distribute independent jobs across several workers with the same API. |
| [Buffer transfers](Transfers.md) | Move large buffers between the caller and workers. |
| [Errors and cleanup](Errors.md) | Handle failed calls, worker replacement, and shutdown. |
| [Runtime setup](Runtime.md) | Load worker modules in browsers, Node.js, and Deno. |

Calls through `.api` copy values into messages using structured cloning. To transfer a buffer with no byte copy, use `call()` with a transfer list. The TypeScript examples get the method types from the worker module's default export.

See the [Threads API Reference](https://ana73l.github.io/dark-star/api/dark-star/threads/).
