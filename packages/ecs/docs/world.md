# World

A world holds the entities, systems, and shared data for one simulation. Call `createWorld()` to start setting it up. Call `.build()` when the setup is complete. A **tick** advances the simulation by one step.

## Configure the builder

Register the components, systems, resources, and events that the world uses. Supply a singleton's initial value in `registerComponent()`. Use `addPlugin()` to add a [plugin](plugins.md) that groups registrations and startup callbacks for a feature.

| Builder method | Use |
| --- | --- |
| `registerComponent(Component)` | Make an entity component, tag, or relationship available to the world. |
| `registerComponent(Singleton, initialValue)` | Set the starting value of a singleton. |
| `registerSystem(system)` | Add a system to the schedule. |
| `registerResource(Resource)` | Create a resource when the world builds. |
| `registerEvent(Event)` | Make an event stream available to producers and readers. |
| `registerThread(Thread)` | Make a dedicated worker available to main-thread systems. |
| `addPlugin(callback)` | Call a function that configures feature registrations on the same builder. |

## Seed a world and run one-off work

The clock system advances a singleton once per tick. The map plugin registers positions and places the first entity during startup. Application code places a second entity through `world.execute()` and reads back the clock and positions.

<!-- language-tabs -->

#### JavaScript

```js
import { EntityCommands, component, createWorld, f32, query, read, singleton, system, u32, write } from '@dark-star/ecs';

const Clock = singleton({ tick: u32 });
const Position = component({ x: f32 });
const advanceClock = system([write(Clock)], (clock) => {
	clock.tick++;
});
const positions = query()
	.with(Position)
	.select(read(Position));

const mapPlugin = (builder) => {
	builder
		.registerComponent(Position)
		.onStartup([EntityCommands], (commands) => {
			commands.spawn([Position], (position) => {
				position.x = 20;
			});
		});
};

const world = await createWorld()
	.registerComponent(Clock, { tick: 0 })
	.registerSystem(advanceClock)
	.addPlugin(mapPlugin)
	.build();

await world.tick(1 / 60);

await world.execute([EntityCommands], (commands) => {
	commands.spawn([Position], (position) => {
		position.x = 24;
	});
});

await world.execute([read(Clock), positions], (clock, rows) => {
	console.log(clock.tick); // 1
	rows.each((position) => {
		console.log(position.x); // 20, then 24
	});
});
```

#### TypeScript

```ts
import { EntityCommands, component, createWorld, f32, query, read, singleton, system, u32, write } from '@dark-star/ecs';
import type { WorldBuilder } from '@dark-star/ecs';

const Clock = singleton({ tick: u32 });
const Position = component({ x: f32 });
const advanceClock = system([write(Clock)], (clock) => {
	clock.tick++;
});
const positions = query()
	.with(Position)
	.select(read(Position));

const mapPlugin = (builder: WorldBuilder) => {
	builder
		.registerComponent(Position)
		.onStartup([EntityCommands], (commands) => {
			commands.spawn([Position], (position) => {
				position.x = 20;
			});
		});
};

const world = await createWorld()
	.registerComponent(Clock, { tick: 0 })
	.registerSystem(advanceClock)
	.addPlugin(mapPlugin)
	.build();

await world.tick(1 / 60);

await world.execute([EntityCommands], (commands) => {
	commands.spawn([Position], (position) => {
		position.x = 24;
	});
});

await world.execute([read(Clock), positions], (clock, rows) => {
	console.log(clock.tick); // 1
	rows.each((position) => {
		console.log(position.x); // 20, then 24
	});
});
```

<!-- /language-tabs -->

## Ticks and application actions

- **Advance.** Await `world.tick(deltaTime)` to run the next step. Pass elapsed time in seconds. If a tick is already running, another call waits for that same tick. The first call supplies its elapsed time.
- **Execute.** Use `world.execute(dependencies, callback)` for one-off work, such as placing a tower after a click. The callback runs on main when the world is idle. Its promise finishes after the ECS applies queued changes and shares them with workers. If the callback throws, the promise rejects. Changes it already made still take effect.

A tick failure rejects that tick and prevents further ticks and command commits on the failed world.

## Startup callbacks

Use `onStartup(parameters, callback)` for work that runs once when main builds a world. Use it to seed an arena, load initial application state into a resource, or spawn the first wave of enemies. Startup runs after configured singleton values and resources are ready.

Startup callbacks run in registration order. The ECS applies each callback's queued commands before starting the next callback. Use two callbacks to create a parent and its children.

1. Spawn the parent in the first callback.
2. Pass a selector for the parent to the second callback and read its live ID.
3. Spawn the children with links to the parent. See [Relationships](relationships.md#attach-and-remove-a-link).

Workers receive the resulting world state when they start.

## System controls

Use `world.systems` with a registered system to temporarily stop or resume its work. This continues the clock example above.

```js
world.systems.pause(advanceClock);
await world.tick(1 / 60); // The clock system does not run.
world.systems.resume(advanceClock);
```

Use `disable()` and `enable()` when deactivating and reactivating a system for a game mode. Disabling resets the system's cadence counters. Pausing retains them.

## Build a world with workers

The bootstrap defines a position component, registers a parallel movement system, and spawns 16,384 entities. The startup callback runs once on main. When the world ticks, the executor distributes batches from the movement query across the available threads.

`useThreads(4, import.meta.url)` requests four workers alongside main. Use `useThreads(1)` to run on the calling thread. The modules below use the same code in both languages. Use `.mjs` for JavaScript or compile `.mts` sources to the shown `.mjs` files for TypeScript.

**`simulation.mjs`**

```js
import { EntityCommands, component, createWorld, f32, query, read, write } from '@dark-star/ecs';

const Position = component({ x: f32 });
export const positions = query()
	.with(Position)
	.select(read(Position));

const move = query()
	.with(Position)
	.select(write(Position))
	.system((rows) => {
		for (const [count, position] of rows) {
			for (let row = 0; row < count; row++) {
				position.x[row] += 1;
			}
		}
	})
	.parallel();

export default createWorld()
	.useThreads(4, import.meta.url)
	.registerComponent(Position)
	.registerSystem(move)
	.onStartup([EntityCommands], (commands) => {
		commands.spawn(16_384, [Position], (position, index) => {
			position.x = index;
		});
	});
```

Build and tick the world from the application's entry point. The inspection counts positions greater than zero. The entity that started at zero should now count alongside the other entities.

**`main.mjs`**

```js
import simulation, { positions } from './simulation.mjs';

const world = await simulation.build();
await world.tick();

const moved = await world.execute([positions], (rows) => {
	let total = 0;
	for (const [count, position] of rows) {
		for (let row = 0; row < count; row++) {
			if (position.x[row] > 0) {
				total++;
			}
		}
	}
	return total;
});

console.log(moved); // 16384
```

See [Multithreading](threading.md) for how the scheduler distributes work and the browser shared-memory requirements.

See [`WorldBuilder`](https://ana73l.github.io/dark-star/api/dark-star/ecs/classes/worldbuilder/) and [`World`](https://ana73l.github.io/dark-star/api/dark-star/ecs/interfaces/world/) in the API Reference.
