# Getting started

To move an entity through a simulation, store its position and velocity in components and let a system update the position on each tick. Start with one entity so the effect of that update is visible in the result.

## Requirements

Use Node.js 24 to run the examples, which build a world with top-level `await`. The code is the same in JavaScript and TypeScript.

## Install

Add `@dark-star/ecs` to the application so it can import the world builder, component factories, and system parameters from one package.

```sh
npm install @dark-star/ecs
```

```sh
pnpm add @dark-star/ecs
```

## Create a world

An entity needs a place in the world before it can move. Define a `Position` component whose `x` and `y` fields use `f32`, a 32-bit floating-point type. Register the component on the world builder so the world can allocate storage for positions when entities spawn.

The startup callback receives `EntityCommands` and uses it to spawn the entity at `(10, 5)`. The world applies the spawn before `.build()` resolves, so the entity is ready for the first tick.

```js
import { EntityCommands, component, createWorld, f32 } from '@dark-star/ecs';

const Position = component({ x: f32, y: f32 });

const world = await createWorld()
	.registerComponent(Position)
	.onStartup([EntityCommands], (commands) => {
		commands.spawn([Position], (position) => {
			position.x = 10;
			position.y = 5;
		});
	})
	.build();
```

## Add a movement system

Give the entity a `Velocity` of `(1, 2)` so it moves one unit along X and two along Y on each tick. The system's query requires both components, and the selector declares that the system reads `Velocity` and writes `Position`. Those declarations let the scheduler account for other systems that use the same data.

The outer loop receives a batch of matching entities, and the inner loop updates each position using the corresponding velocity. This world runs on one thread. When workers are enabled, `.parallel()` lets the scheduler distribute independent batches across threads.

One call to `world.tick()` moves the entity from `(10, 5)` to `(11, 7)`. The example then uses `world.execute()` to run a read-only query and print the updated coordinates.

<!-- movement-example -->

```js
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
	})
	.parallel();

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
		console.log(position.x, position.y);
	});
});
```

## Cleanup

A world can outlive a single tick or level. When the application no longer needs it, await `world.dispose()` so any in-flight work finishes and the world releases its resources and workers.
