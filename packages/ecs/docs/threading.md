# Multithreading

A worker is another thread that can run part of the simulation. With workers enabled, the main thread can take jobs too. The ECS uses each system's reads, writes, and order to decide which jobs can run together. See [Build a world with workers](world.md#build-a-world-with-workers) for the setup.

## Run independent systems concurrently

Both systems change `Velocity`. One moves platforms marked `Kinematic`. The other applies gravity to entities without that tag. The systems can run together because they work on different entities.

```js
import { component, f32, query, tag, write } from '@dark-star/ecs';

const Velocity = component({ y: f32 });
const Kinematic = tag();

const drivePlatforms = query()
	.with(Velocity, Kinematic)
	.select(write(Velocity))
	.system((rows) => {
		for (const [count, velocity] of rows) {
			for (let row = 0; row < count; row++) {
				velocity.y[row] = 0.5;
			}
		}
	});
const applyGravity = query()
	.with(Velocity)
	.without(Kinematic)
	.select(write(Velocity))
	.system((rows) => {
		for (const [count, velocity] of rows) {
			for (let row = 0; row < count; row++) {
				velocity.y[row] -= 0.16;
			}
		}
	});
```

Each system is one job. Running those two jobs together is different from splitting one system with `.parallel()`. If a system needs another's result, order it with `.after()`.

## Split one system into jobs

A query's `.parallel()` lets the executor split work into groups of pages. A system driven by a [resource partition](resources.md#resource-partitions) can split work by region instead. In both cases, the calling thread can claim work as well as workers.

| Work | Choose |
| --- | --- |
| Updating independent groups of entities | [Parallel query system](systems.md#parallel-query-systems) |
| Processing independent tiles of a shared grid | [Parallel resource system](systems.md#parallel-resource-systems) |
| Updating one shared singleton | One system invocation |
| Handling browser input or the DOM | [Main-thread-only system](systems.md#main-thread-only-systems) |

Give each job its own writable rows or region. A parallel query can read a stable singleton or other declared input. Query work with access that cannot be split safely can run as one job. In a single-threaded world the calling thread does the work.

## Publish results between stages

Workers can update component values directly. A system ordered after a writer sees those values. Workers can also send events and resource updates, which the ECS shares before the next group of systems starts.

Spawning, destroying, and changing which components an entity has are queued actions. The main thread applies them at a [commit](commands.md#when-changes-become-visible).

## Share a bootstrap across threads

Main and the workers load the same setup file, so they register components and systems in the same order. Keep browser input, DOM access, and the frame loop in the main entry file. Startup work runs on main. Workers receive the resulting state when they start.

`useThreads(4, bootstrapUrl)` requests four workers alongside main. Use `useThreads(1)` for calling-thread execution. See [World](world.md#build-a-world-with-workers) for the configuration and entry-point code.

## Shared memory and deployment

- **Buffers.** Workers use `SharedArrayBuffer` for component and event data. When shared memory is unavailable, the world uses `ArrayBuffer` and runs on the calling thread.
- **Browsers.** Serve the page with cross-origin isolation for shared memory. Serve the ECS worker entry and make its imports resolvable in the worker build.
- **Errors.** An unexpected worker error or exit rejects the active tick. Subsequent ticks on that world also reject.

See [`WorldBuilder`](https://ana73l.github.io/dark-star/api/dark-star/ecs/classes/worldbuilder/) for `useThreads()`.
