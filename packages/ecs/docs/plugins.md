# Plugins

A **plugin** groups the components, systems, resources, or startup work a feature needs. Define it with `plugin(setup)` and pass the descriptor to a [world builder](world.md) with `addPlugin()`.

For example, a movement plugin can register `Position`, `Velocity`, and the system that updates positions.

## Define a plugin

Movement needs `Position` and `Velocity` wherever the feature is enabled. When the application calls `.addPlugin()`, the builder passes itself to the setup callback immediately. Each descriptor runs once per builder.

Plugin setup runs synchronously. Register asynchronous initialization as a [`Startup` system](systems/phases.md) so the main world can await it during the build.

The same code works in JavaScript and TypeScript.

```js
import { component, f32, plugin, query, read, write } from '@dark-star/ecs';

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

export const MovementPlugin = plugin((builder) => {
	builder
		.registerComponent(Position)
		.registerComponent(Velocity)
		.registerSystem(move);
});
```

Import the same component definitions in other modules that need to query or spawn them.

## Compose plugins

A scene can reuse movement and add its own starting entities. Its plugin installs `MovementPlugin` before registering the startup system, so the components are available when it spawns the first entity.

```js
import { EntityCommands, Startup, plugin, system } from '@dark-star/ecs';

export const ScenePlugin = plugin((builder) => {
	const seedScene = system([EntityCommands], (commands) => {
		commands.spawn([Position, Velocity], (position, velocity) => {
			position.x = 10;
			velocity.x = 2;
		});
	});

	builder
		.addPlugin(MovementPlugin)
		.registerSystem(seedScene, Startup);
});
```

Add `ScenePlugin` with `.addPlugin(ScenePlugin)` in the application's world setup. The startup system runs when the builder creates the main world, so the first entity is ready before the first tick. See [World](world.md#seed-a-world-and-run-one-off-work) for the complete setup pattern.

Plugins that load files can install `AssetsPlugin` and contribute format loaders through a resource factory. [Assets plugin](/dark-star/plugins/assets/)

## Share plugins with workers

Workers need the same registration order to identify the components and systems in a job. Install the same plugins in the shared setup loaded by the main thread and workers, and defer browser-only work such as getting a canvas to a `Startup` system or a main-thread resource.

Use `before()` and `after()` when a system in one plugin depends on a system in another. See [Systems](systems.md#ordering) for ordering and [World](world.md#build-a-world-with-workers) for the shared worker setup.

## Plugin factories

A plugin factory is a function that takes options and returns a descriptor from `plugin()`. Call the factory and pass its result to `addPlugin()`. For example, the scene plugin above can accept the starting position as an option.

```js
import { EntityCommands, Startup, plugin, system } from '@dark-star/ecs';

export const ScenePlugin = ({ startX = 10 } = {}) => plugin((builder) => {
	const seedScene = system([EntityCommands], (commands) => {
		commands.spawn([Position, Velocity], (position, velocity) => {
			position.x = startX;
			velocity.x = 2;
		});
	});

	builder
		.addPlugin(MovementPlugin)
		.registerSystem(seedScene, Startup);
});
```

Install the configured descriptor with `.addPlugin(ScenePlugin({ startX: 20 }))`.

- Keep the factory and plugin setup synchronous. Use a `Startup` system or a resource's `init()` hook for work that needs the initialized main world.
- Define components, systems, resources, and event streams at module scope so other plugins and systems can import the same descriptors. If you reuse a configured plugin in several places, keep its returned descriptor and pass that same object to each `addPlugin()` call. The builder deduplicates by descriptor identity.
- In a multithreaded world, register the same plugins, components, systems, resources, and events in the same order on every thread. Workers call the bootstrap without arguments. Use main-thread options for local initialization. If workers need the resulting values, publish them through shared ECS data.

For example, the browser input factory accepts a DOM element for main-thread listeners. It registers the same input resources and systems when workers call the bootstrap and `target` is undefined.

```js
// bootstrap.js
import { createWorld } from '@dark-star/ecs';
import { BrowserInput } from '@dark-star/input';

export default (target) => createWorld()
	.useThreads(4, import.meta.url)
	.addPlugin(BrowserInput({ target }));
```

```js
// main.js
import prepareWorld from './bootstrap.js';

const target = document.querySelector('#game');
const world = await prepareWorld(target).build();
```

## Available plugins

| Plugin | Description |
| --- | --- |
| [`@dark-star/transforms2`](https://ana73l.github.io/dark-star/plugins/transforms2/) | Provides position, rotation, and scale components for 2D worlds. |
| [`@dark-star/transforms3`](https://ana73l.github.io/dark-star/plugins/transforms3/) | Provides position, rotation, and scale components for 3D worlds. |
| [`@dark-star/geometry2`](https://ana73l.github.io/dark-star/plugins/geometry2/) | Describes 2D shapes with points, rectangles, circles, and axis-aligned bounds. |
| [`@dark-star/geometry3`](https://ana73l.github.io/dark-star/plugins/geometry3/) | Describes 3D shapes with points, boxes, spheres, and axis-aligned bounds. |
| [`@dark-star/kinematics2`](https://ana73l.github.io/dark-star/plugins/kinematics2/) | Provides 2D velocity and acceleration components and systems that move entities each tick. |
| [`@dark-star/kinematics3`](https://ana73l.github.io/dark-star/plugins/kinematics3/) | Provides 3D velocity and acceleration components and systems that move entities each tick. |
| [`@dark-star/input`](https://ana73l.github.io/dark-star/plugins/input/) | Provides keyboard, mouse, touch and pen snapshots and event streams in the browser. |
| [`@dark-star/solid`](https://ana73l.github.io/dark-star/plugins/solid/) | Connects a SolidJS interface to a built world through `WorldProvider`. |

## Plugin metadata

Chain `.meta()` on the plugin declaration to label it for inspection. Use a package-qualified `name` for identification in code and diagnostics, a `displayName` for the label shown in tools, and a `description` to explain what the plugin provides. Each field is optional.

```js
export const MovementPlugin = plugin((builder) => {
	builder
		.registerComponent(Position)
		.registerComponent(Velocity)
		.registerSystem(move);
})
	.meta({
		name: '@example/game/MovementPlugin',
		displayName: 'Movement',
		description: 'Registers position, velocity, and the system that advances positions.'
	});
```

Read `world.plugins` to see the installed descriptors in the order they were added to the builder.
