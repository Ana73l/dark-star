# Multithreading

**Multithreading** lets a world share the work of a tick between the main thread and worker threads. The scheduler uses each system's declared reads, writes, and ordering rules to determine which systems can run together.

The scheduler can also split an eligible `.parallel()` system into jobs. For example, it can divide a movement query into groups so different threads update different entities. See the [worker setup in World](world.md#build-a-world-with-workers).

## Share a bootstrap across threads

A multithreaded world **requires a separate bootstrap module** that the application entry point and every ECS worker can import. Register the world's components, systems, events, resources, and plugins through this module. Export a default function that returns the configured builder.

**`bootstrap.mjs`**

```js
import { component, createWorld, f32 } from '@dark-star/ecs';

const Position = component({ x: f32, y: f32 });

export default () => createWorld()
	.useThreads(4, import.meta.url)
	.registerComponent(Position);
```

Pass the bootstrap's own `import.meta.url` to `.useThreads()`. The count `4` requests four ECS workers alongside the main thread. Use `.useThreads(1)` for a single-threaded world.

**`main.mjs`**

```js
import createSimulation from './bootstrap.mjs';

const builder = createSimulation();
const world = await builder.build();
await world.tick();
await world.dispose();
```

When the main thread builds the world, the ECS starts its workers. Each worker imports the same bootstrap URL, calls the default factory, and builds its local world view. Register definitions in the same order on every invocation so the main thread and workers agree on their IDs.

Keep application startup, browser input, DOM access, and the frame loop in the main entry file. Use `world.execute()` there to seed the world before the first tick. See [World](world.md#build-a-world-with-workers) for a complete example with a parallel system.

## Run independent systems concurrently

Platforms marked `Kinematic` get their velocity from one system, while the gravity system updates entities without that tag. Both systems write `Velocity`, but their filters guarantee that they work on different entities, so they can run together.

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

A movement system can update one group of entities without reading or writing another group's positions. `.parallel()` lets the executor give each job a different group of query pages. For a system defined over a [resource partition](resources.md#resource-partitions), each job receives a region of that resource.

| Work | Choose |
| --- | --- |
| Updating independent groups of entities | [Parallel query system](systems.md#parallel-query-systems) |
| Processing independent tiles of a shared grid | [Parallel resource system](systems.md#parallel-resource-systems) |
| Updating one shared singleton | One system invocation |
| Handling browser input or the DOM | [Main-thread-only system](systems.md#main-thread-only-systems) |

Give each job its own writable rows or region. A parallel query can read a stable singleton or other declared input. Query work with access that cannot be split safely can run as one job. In a single-threaded world the calling thread does the work.

## Publish results between stages

An impact system can use positions updated by a movement system on another thread. Workers write component values into shared memory, so an ordered reader can see those values after the writer finishes. Workers' events and resource updates are published at stage boundaries, between groups of systems that can run together.

Spawning, destroying, and changing which components an entity has are queued actions. The main thread applies them at a [commit](commands.md#when-changes-become-visible).

## Shared memory and deployment

Workers operate on shared component data so they can update their assigned rows without copying them between threads. The runtime must expose shared memory before the world can use this execution model.

- **Buffers.** Workers use `SharedArrayBuffer` for component and event data. When shared memory is unavailable, the world uses `ArrayBuffer` and runs on the calling thread.
- **Browsers.** Enable cross-origin isolation for shared memory. The ECS starts its packaged worker entry and passes the bootstrap URL during initialization. In a bundled app, the build must emit the worker asset and preserve the bootstrap's default export at its runtime URL. Vite emits the worker asset in production through the package's static `new URL(..., import.meta.url)` reference. If the Vite dev server prebundles `@dark-star/ecs`, add the package to `optimizeDeps.exclude` to preserve the worker URL.
- **Errors.** An unexpected worker error or exit rejects the active tick. Subsequent ticks on that world also reject.

See [`WorldBuilder`](https://ana73l.github.io/dark-star/api/dark-star/ecs/classes/worldbuilder/) for `useThreads()`.
