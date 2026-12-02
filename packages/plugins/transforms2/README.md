# @dark-star/transforms2

2D position, rotation, and scale components for [`@dark-star/ecs`](https://github.com/Ana73l/dark-star). Use the same component definitions across movement, physics, and rendering systems in 2D games and simulations.

## Install

Add the plugin to a project that already uses `@dark-star/ecs`.

```sh
npm install @dark-star/transforms2
```

```sh
pnpm add @dark-star/transforms2
```

## Usage

Add `Transforms2` to your world builder to register all three components. Import the component descriptors wherever you spawn or query entities. Your systems control how the values change over time.

```js
import { createWorld, EntityCommands } from '@dark-star/ecs';
import { Position2, Rotation2, Scale2, Transforms2 } from '@dark-star/transforms2';

const world = await createWorld()
	.addPlugin(Transforms2)
	.build();

await world.execute([EntityCommands], (commands) => {
	commands.spawn([Position2, Rotation2, Scale2], (position, rotation, scale) => {
		position.x = 10;
		position.y = 5;
		rotation.radians = Math.PI / 2;
		scale.x = 1;
		scale.y = 1;
	});
});
```

| Component | Float32 fields | Meaning |
| --- | --- | --- |
| `Position2` | `x`, `y` | Position along the two axes. |
| `Rotation2` | `radians` | Angle in radians. Zero is the identity rotation. |
| `Scale2` | `x`, `y` | Per-axis scale factors. Set both to `1` for unit scale. |

## License

[Apache-2.0](./LICENSE)
