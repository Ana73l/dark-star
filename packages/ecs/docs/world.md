# World

A **world** is an independent instance of the ECS. It stores entities and their components, owns shared data such as resources and event streams, and runs registered systems. An application can keep a live match in one world and an editor preview in another, then advance each on its own schedule.

`createWorld()` returns a builder for configuring the world. Call `.build()` to create it, then call `world.tick()` for each simulation step.

## Configure the builder

Before a match begins, the builder needs the component definitions, gameplay systems, and shared services the match will use. Register a singleton with its initial value and use a [plugin](plugins.md) when a feature brings several registrations and startup systems.

| Builder method | Use |
| --- | --- |
| `registerComponent(Component)` | Make an entity component, tag, or relationship available to the world. |
| `registerComponent(Singleton, initialValue)` | Set the starting value of a singleton. |
| `registerSystem(system)` | Schedule a system for ticks or register a [reactive system](systems/reactive.md) for component changes. |
| `registerSystem(system, phase)` | Assign a system to a [phase](systems/phases.md) for startup, ticks, or cleanup. |
| `registerResource(Resource)` | Create a resource when the world builds. |
| `registerEvent(Event)` | Make an event stream available to producers and readers. |
| `registerThread(Thread)` | Make a dedicated worker available to main-thread systems. |
| `addPlugin(Plugin)` | Run a plugin descriptor's setup on this builder. |

## Built-in singletons

Every world registers these singletons automatically during `.build()`.

- ### Time

  The world’s simulation clock. Pass `read(Time)` to movement systems, timers, or any system that needs to know how far the simulation advanced. Main-thread and worker systems receive the same clock values for a tick.

  | Name | Type | Description |
  | --- | --- | --- |
  | `deltaSeconds` | `f64` | Time step in seconds passed to `world.tick()`. Defaults to `0` when the argument is omitted. |
  | `elapsedSeconds` | `f64` | Sum of all time steps since the world was built, including the current tick, in seconds. |
  | `tick` | `f64` | Number of ticks the world has started. The first tick has a value of `1`, even if its delta is zero. |

  All fields start at `0`. Simulation time advances only by the delta supplied to each tick, so time spent waiting between ticks does not advance the clock.

## Seed a world and run one-off work

A map can start with one entity and accept placement requests once the simulation is running. The plugin registers positions and spawns the first entity during startup. Application code places a second entity through `world.execute()` and reads positions and the clock through declared parameters.

```js
import {
	EntityCommands, Startup, component, createWorld, f32, plugin, query, read,
	singleton, system, u32, write
} from '@dark-star/ecs';

const Clock = singleton({ tick: u32 });
const Position = component({ x: f32 });
const advanceClock = system([write(Clock)], (clock) => {
	clock.tick++;
});
const positions = query()
	.with(Position)
	.select(read(Position));

const seedMap = system([EntityCommands], (commands) => {
	commands.spawn([Position], (position) => {
		position.x = 20;
	});
});

const mapPlugin = plugin((builder) => {
	builder
		.registerComponent(Position)
		.registerSystem(seedMap, Startup);
});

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
	for (const [count, position] of rows) {
		for (let row = 0; row < count; row++) {
			console.log(position.x[row]); // 20, then 24
		}
	}
});
```

## Ticks and application actions

The frame loop advances the simulation, while input handlers may need to request a single change between ticks. The world serializes both kinds of work so a callback can resolve its parameters and finish before another operation uses the same state.

- **Advance.** Await `world.tick(deltaSeconds)` to run the next step. The world updates its built-in [`Time` singleton](#time) before running systems. Calls made while a tick is in flight share that tick and its delta.
- **Execute.** Use `world.execute(dependencies, callback)` for one-off work, such as placing a tower after a click. The callback runs on main when the world is idle. Its promise finishes after the ECS applies queued changes and shares them with workers. If the callback throws, the promise rejects. Changes it already made still take effect.

Await `world.execute()` from application code outside a running system or another world callback, because the queued operation waits for current work to finish. If a system or commit fails, the tick rejects and the world stops accepting ticks and command commits.

## Read the world after a tick

A replay timeline needs one update for each completed simulation step. `world.onAfterTick(callback)` runs on the main thread after the world applies the final commands and before the tick promise resolves. A listener can read the committed state without joining the system schedule.

```js
import { Time, createWorld, read } from '@dark-star/ecs';

const world = await createWorld().build();
const clock = read(Time);
const stop = world.onAfterTick((current) => {
	const time = clock.resolve(current);
	console.log(time.tick, time.elapsedSeconds);
});

await world.tick(0.5); // 1, 0.5
stop();
await world.tick(0.5);
await world.dispose();
```

Listeners run in registration order once per successful tick, even when several callers share its promise. Startup, manual commits, `world.execute()`, and failed simulation steps produce no notification. Calling the returned function removes that subscription immediately. A listener added during publication starts on the next tick.

For an initial read outside the callback, check `world.isBusy`. When it returns `false`, application code can read the world synchronously. A panel that opens while workers are running can wait for the next notification. The tick remains busy during publication, when listeners can already read its committed data.

Keep listeners synchronous and copy any values needed later, because a later tick can reuse the same storage. The world does not await listener promises. If a listener throws, the remaining listeners still run and `tick()` rejects. The simulation has already committed, so the next tick can proceed.

## Startup systems

To spawn the first wave before gameplay begins, register a system with `.registerSystem(spawnWave, Startup)`. The [`Startup` phase](systems/phases.md#run-setup-and-cleanup-once) runs once on the main thread after singletons and resources are available.

The world applies the commands queued by each startup system before running the next one. For example, when a child needs a live parent ID, order the second system with `.after(spawnParent)`.

1. Spawn the parent in the first system.
2. Pass a selector for the parent to the second system and read its live ID.
3. Spawn the children and attach links to the parent using its live ID. See [Relationships](relationships.md#attach-and-remove-a-link).

Workers receive the resulting world state when they start.

## System controls

An editor can pause the simulation clock while leaving input and presentation systems active. Use `world.systems` to pause or resume an individual registered system.

```js
world.systems.pause(advanceClock);
await world.tick(1 / 60); // The clock system does not run.
world.systems.resume(advanceClock);
```

Use `disable()` and `enable()` when a game mode should deactivate a system and restart its timing when it returns. Disabling resets the timing counters, while pausing saves their progress for when the system resumes.

Reactive systems also support `disable()` and `enable()`. A disabled system skips matching changes, so enabling it only affects future changes. The timing controls `pause()` and `resume()` apply to recurring systems.

## Build a world with workers

Every worker needs the same component and system definitions to process its share of a tick. Put those registrations in a shared setup module, called the **bootstrap**, and export a function that returns the builder. In this setup, the main thread spawns 16,384 entities once, and the scheduler can split the movement query's batches across the available threads.

`useThreads(4, import.meta.url)` requests four workers alongside main. Use `useThreads(1)` to run on the calling thread. The modules below use the same code in both languages. Use `.mjs` for JavaScript or compile `.mts` sources to the shown `.mjs` files for TypeScript.

**`simulation.mjs`**

```js
import { component, createWorld, f32, query, read, write } from '@dark-star/ecs';

export const Position = component({ x: f32 });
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

export default () => createWorld()
	.useThreads(4, import.meta.url)
	.registerComponent(Position)
	.registerSystem(move);
```

The application's entry point builds the world, seeds it with `world.execute()`, and advances it by one tick. After movement, even the entity that started at zero has a positive position, so the inspection counts all 16,384 entities.

**`main.mjs`**

```js
import { EntityCommands } from '@dark-star/ecs';

import prepareWorld, { Position, positions } from './simulation.mjs';

const world = await prepareWorld().build();
await world.execute([EntityCommands], (commands) => {
	commands.spawn(16_384, [Position], (position, index) => {
		position.x = index;
	});
});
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

## Cleanup

Closing a match or editor preview can leave a tick or an application callback in progress. Await `world.dispose()` so accepted work finishes before the world releases its resources, storage, and workers. Register cleanup that needs injected parameters with `.registerSystem(saveMatch, Dispose)` while configuring the builder.

For application objects that connect to a running world, `world.onDispose(callback)` accepts a single callback that receives the closing world. For example, a match can stop its browser listeners automatically when the world shuts down.

```js
const controls = new AbortController();
window.addEventListener('keydown', handleKey, { signal: controls.signal });

const cancelCleanup = world.onDispose(() => {
	controls.abort();
});
```

Call `cancelCleanup()` if the controls disconnect early. Otherwise, after the `Dispose` systems finish, the world awaits each remaining callback once in registration order. Resources are still available, though new ticks and `world.execute()` calls are closed. Disposal also releases all after-tick subscriptions.

See [`WorldBuilder`](https://ana73l.github.io/dark-star/api/dark-star/ecs/classes/worldbuilder/) and [`World`](https://ana73l.github.io/dark-star/api/dark-star/ecs/interfaces/world/) in the API Reference.
