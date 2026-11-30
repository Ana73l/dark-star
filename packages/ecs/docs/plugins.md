# Plugins

A plugin is a function that configures a world builder. Use one to keep the registrations for a feature together. For example, a movement plugin can register its position and velocity components and the system that updates them.

## Define a plugin

A plugin receives the same builder passed through the application's setup chain. Its body runs when the application calls `.addPlugin()`. This example registers everything needed to move entities that have both components.

<!-- language-tabs -->

#### JavaScript

```js
import { component, f32, query, read, write } from '@dark-star/ecs';

const Position = component({ x: f32 });
const Velocity = component({ x: f32 });

const move = query()
	.with(Position, Velocity)
	.select(write(Position), read(Velocity))
	.system((rows) => {
		for (const [count, positions, velocities] of rows) {
			for (let row = 0; row < count; row++) {
				positions.x[row] += velocities.x[row];
			}
		}
	});

export const MovementPlugin = (builder) => {
	builder
		.registerComponent(Position)
		.registerComponent(Velocity)
		.registerSystem(move);
};
```

#### TypeScript

```ts
import { component, f32, query, read, write } from '@dark-star/ecs';
import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

const Position = component({ x: f32 });
const Velocity = component({ x: f32 });

const move = query()
	.with(Position, Velocity)
	.select(write(Position), read(Velocity))
	.system((rows) => {
		for (const [count, positions, velocities] of rows) {
			for (let row = 0; row < count; row++) {
				positions.x[row] += velocities.x[row];
			}
		}
	});

export const MovementPlugin = (builder: WorldBuilder<WorldContext>) => {
	builder
		.registerComponent(Position)
		.registerComponent(Velocity)
		.registerSystem(move);
};
```

<!-- /language-tabs -->

In TypeScript, `WorldBuilder<WorldContext>` describes a builder that can configure both the main world and worker worlds. Import the same component definitions in other modules that need to query or spawn them.

## Compose plugins

A plugin can add another plugin. Add this example to the same module as `MovementPlugin`. It includes movement and supplies a startup callback that places the first moving entity.

<!-- language-tabs -->

#### JavaScript

```js
import { EntityCommands } from '@dark-star/ecs';

export const ScenePlugin = (builder) => {
	builder
		.addPlugin(MovementPlugin)
		.onStartup([EntityCommands], (commands) => {
			commands.spawn([Position, Velocity], (position, velocity) => {
				position.x = 10;
				velocity.x = 2;
			});
		});
};
```

#### TypeScript

```ts
import { EntityCommands } from '@dark-star/ecs';

export const ScenePlugin = (builder: WorldBuilder<WorldContext>) => {
	builder
		.addPlugin(MovementPlugin)
		.onStartup([EntityCommands], (commands) => {
			commands.spawn([Position, Velocity], (position, velocity) => {
				position.x = 10;
				velocity.x = 2;
			});
		});
};
```

<!-- /language-tabs -->

Add `ScenePlugin` with `.addPlugin(ScenePlugin)` in the application's world setup. The startup callback runs when the builder creates the main world, so the first entity is ready before the first tick. See [World](world.md#seed-a-world-and-run-one-off-work) for the complete setup pattern.

## Share plugins with workers

The main thread and ECS workers load the same setup when workers are enabled. Add the same plugins in the same order on every thread. Keep browser-only setup, such as getting a canvas, in an `onStartup()` callback or a main-thread resource.

Use `before()` and `after()` when a system in one plugin depends on a system in another. See [Systems](systems.md#ordering) for ordering and [World](world.md#build-a-world-with-workers) for the shared worker setup.
