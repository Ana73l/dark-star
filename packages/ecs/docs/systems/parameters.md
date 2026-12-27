# System parameters

A **system parameter** tells the ECS what to pass to a system callback. A score system might read point awards and update a shared score. It declares those two inputs up front, and the callback receives them in the same order.

```js
import { event, read, singleton, system, u32, write } from '@dark-star/ecs';

const PointsAwarded = event({ amount: u32 });
const Score = singleton({ total: u32 });

const applyPoints = system([read(PointsAwarded), write(Score)], (awards, score) => {
	for (const [count, batch] of awards) {
		for (let row = 0; row < count; row++) {
			score.total += Number(batch.amount[row]);
		}
	}
});
```

When a system is created with `selector.system(parameters, callback)`, the query result is the first argument, followed by the parameters in order. Use `system([], callback)` when the callback needs no ECS inputs.

Systems in [`Startup` and `Dispose`](phases.md#run-setup-and-cleanup-once) resolve their parameters on the main thread. Application code can also request parameters for one-off work through [`world.execute()`](../world.md#seed-a-world-and-run-one-off-work) and `world.onDispose()`.

## Available parameters

| Parameter | Use it to |
| --- | --- |
| [Query selector](parameters/query-selectors.md) | Iterate entities matching a filter and read or update their components. |
| [Entity lookup](parameters/entity-lookup.md) | Access components of an entity whose ID is already known. |
| [Singleton](parameters/singletons.md) | Read or update one set of schema-backed fields shared by the world. |
| [System state](parameters/system-state.md) | Retain schema-backed values private to one system and shared across its executing threads. |
| [System local](parameters/system-local.md) | Reuse a value owned by one system on each executing thread. |
| [Resource](parameters/resources.md) | Use an application object such as a spatial index, cache, or renderer. |
| [Resource partition](parameters/resource-partitions.md) | Process one region of a resource per system invocation. |
| [Event stream](parameters/event-streams.md) | Send or read records about something that happened in the world. |
| [EntityCommands](parameters/entity-commands.md) | Queue entity creation, destruction, and component changes. |
| [World](parameters/world.md) | Access the main world's services and synchronization controls. |
| [Dedicated thread](parameters/dedicated-threads.md) | Call an API exposed by a worker registered with the world. |
| [Custom parameter](parameters/custom-parameters.md) | Supply an application-specific value and describe its scheduling requirements. |

## Declare access

Use `read()` for data the system only observes and `write()` for data it may change. The scheduler uses these declarations to decide which systems can run together. A read and a write to the same score, for example, require separate execution. If the reader needs the updated score on the same tick, specify the [system order](../systems.md#ordering) with `.after()` or `.before()`.

For regular entity components, declare access inside a selector or an entity lookup, such as `.select(write(Position))` or `entityLookup(read(Health))`. Wrap a singleton, system state, resource, or event directly when passing it to a system. A bare system state, resource, resource partition, or event descriptor declares write access. Pass `SystemLocal()` directly to a registered system to give it exclusive access to its thread-local value.

## Thread placement

A main-thread-only input keeps the entire system on the main thread. For example, a minimap system that reads shared positions still runs on main when it also receives a browser canvas resource. When all parameters can resolve on workers, the scheduler can use a worker if the world is configured for it. See [Multithreading](../threading.md).
