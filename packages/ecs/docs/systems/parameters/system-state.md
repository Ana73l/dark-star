# System state

`SystemState()` gives a registered system persistent, schema-backed fields. Use it for timers, counters, progress through a simulation, or other values owned by one system. The state belongs to the world instance and survives between invocations of the system, including when it executes on a different worker.

## Retain a timer

A production system spawns an item whenever enough simulation time has elapsed. Its state holds the accumulated time and the production interval. Set the interval through the optional initial data when declaring the state.

```js
import { EntityCommands, SystemState, Time, createWorld, f64, read, system, tag } from '@dark-star/ecs';

const ProducedItem = tag();

const produceItems = system([
	SystemState({ elapsedSeconds: f64, intervalSeconds: f64 }, { intervalSeconds: 2 }),
	read(Time),
	EntityCommands
], (state, time, commands) => {
	state.elapsedSeconds += time.deltaSeconds;

	while (state.elapsedSeconds >= state.intervalSeconds) {
		state.elapsedSeconds -= state.intervalSeconds;
		commands.spawn([ProducedItem]);
	}
});

const world = await createWorld()
	.registerComponent(ProducedItem)
	.registerSystem(produceItems)
	.build();
```

The callback receives scalar properties backed by a single row of structure-of-arrays (SoA) storage. Use the same [schema fields](../../components.md#supported-component-fields) as for data components, such as `f32`, `f64`, `u32`, and `bool`. Initial data is optional and may supply any subset of the fields. Omitted fields use the zero-initialized storage value for their type.

Each parameter slot receives its own state row during world construction. Even when two systems reuse the same state descriptor, each has independent values. The same applies to multiple slots in a single system. Register the system through the world builder and the ECS manages the state automatically.

## Access and parallel execution

Pass `SystemState()` directly or wrap the descriptor in `write()` to update its fields. A writable state keeps query or resource-partition work together in one job, because every shard would otherwise update the same row. The scheduler can still dispatch the whole system to an ECS worker.

Wrap the descriptor in `read()` when a system only needs to read its values. Every parallel job receives a readonly view of the same state.

```js
import { SystemState, component, f32, query, read, write } from '@dark-star/ecs';

const Temperature = component({ degrees: f32 });

const cool = query()
	.with(Temperature)
	.select(write(Temperature))
	.system([read(SystemState({ minimum: f32, amount: f32 }, { minimum: 20, amount: 0.1 }))], (rows, state) => {
		for (const [count, temperatures] of rows) {
			const degrees = temperatures.degrees;

			for (let row = 0; row < count; row++) {
				degrees[row] = Math.max(state.minimum, degrees[row] - state.amount);
			}
		}
	})
	.parallel();
```

In a multithreaded world, the main world initializes the backing memory once and each worker binds its view to the same shared buffer. The ECS retains this memory across ticks, pauses, and disables. A newly built world begins with its own initial data. Disposal releases the world's bindings.

Use a [singleton](singletons.md) for data that several systems must access. Use [SystemLocal](system-local.md) for scratch buffers and objects that each worker can maintain independently. System state parameters belong to registered systems. One-off world callbacks and resource factories have no system state binding.
