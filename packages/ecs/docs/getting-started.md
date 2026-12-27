# Getting started

`@dark-star/ecs` is an entity component system (ECS) for building games and simulations in JavaScript and TypeScript. It runs in browsers, Node.js, and Deno.

An **entity** is an ID for something in the game, and its **components** hold data such as position or health. A **system** is a function that works with that data. A player and a crate can carry the same physics components, so one gravity system can update both, while a separate system handles entities with an input component.

A **query** finds the entities that have the components a system needs. The **world** holds the entities and runs the registered systems each time it ticks.

## Install

Install `@dark-star/ecs` in the application.

```sh
npm install @dark-star/ecs
```

```sh
pnpm add @dark-star/ecs
```

## Create a world

Start with a `Position` component to give an entity a place in the world. Its `x` and `y` coordinates use `f32`, a 32-bit floating-point field type. Register the component on the world builder so the world knows how to store positions.

A system in the [`Startup` phase](systems/phases.md) runs once while the world is being built. Give it `EntityCommands` to spawn a player at `(10, 5)`. The world applies that command before `build()` returns.

```js
import { EntityCommands, Startup, component, createWorld, f32, system } from '@dark-star/ecs';

const Position = component({ x: f32, y: f32 });

const spawnPlayer = system([EntityCommands], (commands) => {
	commands.spawn([Position], (position) => {
		position.x = 10;
		position.y = 5;
	});
});

const world = await createWorld()
	.registerComponent(Position)
	.registerSystem(spawnPlayer, Startup)
	.build();
```

## Add a movement system

Add a `Velocity` component and give the entity a velocity of `(1, 2)`. The movement system matches entities with both `Position` and `Velocity`. It reads each velocity and adds it to the corresponding position, so any entity with those two components can move.

The `read()` and `write()` calls tell the scheduler how the system uses each component so it can coordinate with other systems that access the same data. The outer loop takes one batch of matching entities at a time, and the inner loop updates their positions. The world runs on one thread by default, while `.parallel()` allows the system to split work across threads when workers are enabled.

Call `world.tick()` once to move the entity from `(10, 5)` to `(11, 7)`, then read the updated position with a query passed to `world.execute()`.

<!-- movement-example -->

```js
import { EntityCommands, Startup, component, createWorld, f32, query, read, system, write } from '@dark-star/ecs';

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

const spawnPlayer = system([EntityCommands], (commands) => {
	commands.spawn([Position, Velocity], (position, velocity) => {
		position.x = 10;
		position.y = 5;
		velocity.x = 1;
		velocity.y = 2;
	});
});

const world = await createWorld()
	.registerComponent(Position)
	.registerComponent(Velocity)
	.registerSystem(move)
	.registerSystem(spawnPlayer, Startup)
	.build();

await world.tick();

const positions = query()
	.with(Position)
	.select(read(Position));
await world.execute([positions], (entities) => {
	for (const [count, position] of entities) {
		for (let row = 0; row < count; row++) {
			console.log(position.x[row], position.y[row]);
		}
	}
});
```

## Cleanup

When the world is no longer needed, await `world.dispose()`. It waits for active work and releases the resources and workers the world owns.
