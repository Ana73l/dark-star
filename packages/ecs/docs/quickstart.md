# Quickstart

Create a small world with one moving entity. The example defines two components, registers a system that updates positions, and runs one tick. It uses the same code in JavaScript and TypeScript.

## Install the ECS

```sh
npm install @dark-star/ecs
```

```sh
pnpm add @dark-star/ecs
```

Run the example as an ES module so it can use top-level `await`. Save it as `movement.mjs` for JavaScript or `movement.mts` for TypeScript. A browser can load it through an application bundler.

## Decide what the system needs

| Part | Role |
| --- | --- |
| `Position` | Holds each entity's current coordinates. |
| `Velocity` | Holds how far that entity moves per tick in this example. |
| `with(Position, Velocity)` | Matches only entities with both components. |
| `select(write(Position), read(Velocity))` | Gives the system writable position columns and read-only velocity columns. |
| `EntityCommands` | Lets the startup callback spawn the first entity. |

The movement system walks batches of matching entities. Each batch starts with the number of live rows, followed by the selected columns in declaration order.

## Build and run the world

Start at `(10, 5)` and add a velocity of `(1, 2)`. The spawn initializer writes both components before the first tick.

```js title="movement.mjs"
import { EntityCommands, component, createWorld, f32, query, read, write } from '@dark-star/ecs';

const Position = component({ x: f32, y: f32 });
const Velocity = component({ x: f32, y: f32 });

const move = query()
	.with(Position, Velocity)
	.select(write(Position), read(Velocity))
	.system((entities) => {
		for (const [count, position, velocity] of entities) {
			for (let row = 0; row < count; row++) {
				position.x[row] += velocity.x[row];
				position.y[row] += velocity.y[row];
			}
		}
	});

const world = await createWorld()
	.registerComponent(Position)
	.registerComponent(Velocity)
	.registerSystem(move)
	.onStartup([EntityCommands], (commands) => {
		commands.spawn([Position, Velocity], (position, velocity) => {
			position.x = 10;
			position.y = 5;
			velocity.x = 1;
			velocity.y = 2;
		});
	})
	.build();

await world.tick();

const positions = query()
	.with(Position)
	.select(read(Position));
await world.execute([positions], (entities) => {
	entities.each((position) => {
		console.log(position.x, position.y); // 11 7
	});
});
```

## Follow the state through the tick

1. `createWorld()` returns a builder. Its registrations tell the world which components and systems to use.
2. `build()` creates the world and runs the startup callback on main. It applies that callback's queued commands before it resolves.
3. `tick()` runs the registered movement system. One tick moves the entity to `(11, 7)`.
4. `execute()` runs the readback on main after the tick. Its selector asks only for positions. The `each()` callback reads one position view at a time.

Changing the initial velocity changes the first tick's result. Calling `world.tick()` twice moves the entity to `(12, 9)`. Copy coordinate values if the application needs to retain them beyond the inspection callback.

## Continue with the Guide

- [Components](components.md) covers tags, singleton values, and storage layouts.
- [Queries](queries.md) shows how to match multiple shapes and skip unchanged pages.
- [World](world.md) explains builders, plugins, startup, and one-off work.
- [Multithreading](threading.md) walks through running an eligible system across workers.

## Cleanup

- **World shutdown.** Await `world.dispose()` when the world is finished. It stops accepting work, lets work already accepted finish, then releases resources and workers. Repeated calls return the same promise. The world also supports `await using`.
- **Shutdown callbacks.** Register `world.onDispose(dependencies, callback)` for application-owned services such as a renderer. The main world resolves the dependencies after active work finishes, while its services and resources are still available. The returned function unregisters the callback. Later callbacks and service cleanup still run if a callback fails.
- **Resource instances.** `ResourceLifecycle` supports an optional synchronous `dispose()` hook. An instance can also implement `Symbol.dispose`. Each world disposes its resource instances in reverse dependency order.
- **Failed ticks.** Dispose the failed world and build a new one to resume simulation with a fresh world and worker pool.
