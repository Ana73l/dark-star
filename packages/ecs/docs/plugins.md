# Plugins

A **plugin** is a function that configures a [world builder](world.md). It groups the components, systems, resources, or startup work a feature needs, so multiple worlds can share that configuration through `addPlugin()`.

For example, a movement plugin can register `Position`, `Velocity`, and the system that updates positions.

## Define a plugin

Movement needs `Position` and `Velocity` wherever the feature is enabled. When the application calls `.addPlugin()`, the builder passes itself to the plugin so it can register both components and the system that uses them.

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
import { component, f32, query, read, write, type Plugin } from '@dark-star/ecs';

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

export const MovementPlugin: Plugin = (builder) => {
	builder
		.registerComponent(Position)
		.registerComponent(Velocity)
		.registerSystem(move);
};
```

<!-- /language-tabs -->

In TypeScript, the `Plugin` annotation gives the builder parameter its type. Import the same component definitions in other modules that need to query or spawn them.

## Compose plugins

A scene can reuse movement and add its own starting entities. Its plugin installs `MovementPlugin` before registering the startup callback, so the components are available when the callback spawns the first entity.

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
import { EntityCommands, type Plugin } from '@dark-star/ecs';

export const ScenePlugin: Plugin = (builder) => {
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

Workers need the same registration order to identify the components and systems in a job. Install the same plugins in the shared setup loaded by the main thread and workers, and defer browser-only work such as getting a canvas to `onStartup()` or a main-thread resource.

Use `before()` and `after()` when a system in one plugin depends on a system in another. See [Systems](systems.md#ordering) for ordering and [World](world.md#build-a-world-with-workers) for the shared worker setup.

## Available plugins

| Plugin | Description |
| --- | --- |
| [`@dark-star/transforms2`](https://ana73l.github.io/dark-star/plugins/transforms2/) | Provides position, rotation, and scale components for 2D worlds. |
| [`@dark-star/transforms3`](https://ana73l.github.io/dark-star/plugins/transforms3/) | Provides position, rotation, and scale components for 3D worlds. |
| [`@dark-star/kinematics2`](https://ana73l.github.io/dark-star/plugins/kinematics2/) | Provides 2D velocity and acceleration components and systems that move entities each tick. |
| [`@dark-star/kinematics3`](https://ana73l.github.io/dark-star/plugins/kinematics3/) | Provides 3D velocity and acceleration components and systems that move entities each tick. |
