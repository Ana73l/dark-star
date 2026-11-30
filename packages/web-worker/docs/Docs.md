# Worker messaging across runtimes

`@dark-star/web-worker` starts background workers in browsers, Node.js, and Deno. The main thread gets a handle for sending and receiving messages. Inside the worker, the messaging scope provides the other end of that connection. The app decides what each message contains.

## Install

```sh
npm install @dark-star/web-worker
```

```sh
pnpm add @dark-star/web-worker
```

## Run a worker

- [Send and receive messages](messaging.md). Request a terrain heightmap, return the result, and transfer its backing buffer.
- [Configure the runtime and worker lifetime](runtime.md). Set a script URL and options, handle runtime failures, and stop workers.

Use [`@dark-star/threads`](../../threads/docs/Docs.md) to call named methods or distribute jobs across a pool. See the [Web Worker API Reference](https://ana73l.github.io/dark-star/api/dark-star/web-worker/) for factory, handle, and scope members.
