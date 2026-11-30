# Worker messaging across runtimes

A game can generate a heightmap in a worker and send it back as an array. `@dark-star/web-worker` provides a caller handle and a worker scope with a common messaging interface, so browsers, Node.js, and Deno can use the same request and reply code.

## Install

Add the package to the application that creates the workers and to the modules that receive its messages.

```sh
npm install @dark-star/web-worker
```

```sh
pnpm add @dark-star/web-worker
```

## Run a worker

The caller starts the worker and owns its lifetime, while the worker module receives messages and sends results back.

- [Send and receive messages](messaging.md). Request a terrain heightmap, return the result, and transfer its backing buffer.
- [Configure the runtime and worker lifetime](runtime.md). Set a script URL and options, handle runtime failures, and stop workers.

Use [`@dark-star/threads`](../../threads/docs/Docs.md) to call named methods or distribute jobs across a pool. See the [Web Worker API Reference](https://ana73l.github.io/dark-star/api/dark-star/web-worker/) for factory, handle, and scope members.
