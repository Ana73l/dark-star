# Running tasks on workers

`@dark-star/threads` runs functions on background threads. Use `expose()` to list the functions a worker provides. Call them from the main thread and await their results.

## Install

```sh
npm install @dark-star/threads
```

```sh
pnpm add @dark-star/threads
```

## Choose how to run the work

| Start here | Use it for |
| --- | --- |
| [Dedicated worker](ThreadHandle.md) | Keep state in one worker, or run stages of a computation on the same worker. |
| [Worker pool](ThreadPool.md) | Distribute independent jobs across several workers with the same API. |
| [Buffer transfers](Transfers.md) | Move large buffers between the caller and workers. |
| [Errors and cleanup](Errors.md) | Handle failed calls, worker replacement, and shutdown. |
| [Runtime setup](Runtime.md) | Load worker modules in browsers, Node.js, and Deno. |

Calls through `.api` copy values into messages using structured cloning. To transfer a buffer with no byte copy, use `call()` with a transfer list. The TypeScript examples get the method types from the worker module's default export.

See the [Threads API Reference](https://ana73l.github.io/dark-star/api/dark-star/threads/).
