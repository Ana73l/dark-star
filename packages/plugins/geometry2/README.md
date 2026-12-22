# @dark-star/geometry2

2D points, rectangles, circles, and axis-aligned bounds for [`@dark-star/ecs`](https://github.com/Ana73l/dark-star). Share shape data across gameplay systems, renderers, and level editors.

## Install

Add the plugin to a project that already uses `@dark-star/ecs`.

```sh
npm install @dark-star/geometry2
```

```sh
pnpm add @dark-star/geometry2
```

## Usage

Add `Geometry2` to register all four components. A rectangular region of a tile map can store its world coordinates directly in `Aabb2`.

```js
import { createWorld, EntityCommands } from '@dark-star/ecs';
import { Aabb2, Geometry2 } from '@dark-star/geometry2';

const world = await createWorld()
	.addPlugin(Geometry2)
	.build();

await world.execute([EntityCommands], (commands) => {
	commands.spawn([Aabb2], (bounds) => {
		bounds.minX = -8;
		bounds.minY = 2;
		bounds.maxX = 4;
		bounds.maxY = 7;
	});
});
```

| Component | Float32 fields | Meaning |
| --- | --- | --- |
| `Point2` | None (tag) | A single point at the entity's position. |
| `Box2` | `halfWidth`, `halfHeight` | Distances from the center to the edges along the local X and Y axes. |
| `Circle2` | `radius` | Distance from the center to the circumference. |
| `Aabb2` | `minX`, `minY`, `maxX`, `maxY` | Opposite corners of an axis-aligned rectangle in world coordinates. |

For centered shapes, supply the position separately using `Position2` from `@dark-star/transforms2` or a custom component. The plugin registers only geometry data. Your systems control how shapes move and how bounds are updated.

See the [geometry2 guide](https://ana73l.github.io/dark-star/plugins/geometry2/) for dimensions and coordinate conventions.

## License

[Apache-2.0](./LICENSE)
