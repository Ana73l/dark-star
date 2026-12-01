# @dark-star/transforms3

3D position, quaternion rotation, and scale components for [`@dark-star/ecs`](https://github.com/Ana73l/dark-star). Use the same component definitions across movement, physics, and rendering systems in 3D games and simulations.

## Install

If your project already has `@dark-star/ecs`, install the plugin with npm or pnpm.

```sh
npm install @dark-star/transforms3
```

```sh
pnpm add @dark-star/transforms3
```

For a new project, install the plugin and its peer dependency together.

```sh
npm install @dark-star/ecs @dark-star/transforms3
```

```sh
pnpm add @dark-star/ecs @dark-star/transforms3
```

## Usage

Add `Transforms3` to your world builder to register all three components. Import the component descriptors wherever you spawn or query entities. Your systems control how the values change over time.

```js
import { createWorld, EntityCommands } from '@dark-star/ecs';
import { Position3, Rotation3, Scale3, Transforms3 } from '@dark-star/transforms3';

const world = await createWorld()
	.addPlugin(Transforms3)
	.build();

await world.execute([EntityCommands], (commands) => {
	commands.spawn([Position3, Rotation3, Scale3], (position, rotation, scale) => {
		position.x = 10;
		position.y = 5;
		position.z = 2;
		rotation.x = 0;
		rotation.y = 0;
		rotation.z = 0;
		rotation.w = 1;
		scale.x = 1;
		scale.y = 1;
		scale.z = 1;
	});
});
```

| Component | Float32 fields | Meaning |
| --- | --- | --- |
| `Position3` | `x`, `y`, `z` | Position along the three axes. |
| `Rotation3` | `x`, `y`, `z`, `w` | Unit quaternion in that order. Use `(0, 0, 0, 1)` for the identity rotation. |
| `Scale3` | `x`, `y`, `z` | Per-axis scale factors. Set all three to `1` for unit scale. |

## License

[Apache-2.0](./LICENSE)
