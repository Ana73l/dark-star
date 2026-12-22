# @dark-star/geometry3

3D points, boxes, spheres, and axis-aligned bounds for [`@dark-star/ecs`](https://github.com/Ana73l/dark-star). Share shape data across gameplay systems, renderers, and level editors.

## Install

Add the plugin to a project that already uses `@dark-star/ecs`.

```sh
npm install @dark-star/geometry3
```

```sh
pnpm add @dark-star/geometry3
```

## Usage

Add `Geometry3` to register all four components. A crate measuring 6 by 4 by 2 units stores half of each dimension in `Box3`.

```js
import { createWorld, EntityCommands } from '@dark-star/ecs';
import { Box3, Geometry3 } from '@dark-star/geometry3';

const world = await createWorld()
	.addPlugin(Geometry3)
	.build();

await world.execute([EntityCommands], (commands) => {
	commands.spawn([Box3], (box) => {
		box.halfWidth = 3;
		box.halfHeight = 2;
		box.halfDepth = 1;
	});
});
```

| Component | Float32 fields | Meaning |
| --- | --- | --- |
| `Point3` | None (tag) | A single point at the entity's position. |
| `Box3` | `halfWidth`, `halfHeight`, `halfDepth` | Distances from the center to the faces along the local X, Y, and Z axes. |
| `Sphere3` | `radius` | Distance from the center to the surface. |
| `Aabb3` | `minX`, `minY`, `minZ`, `maxX`, `maxY`, `maxZ` | Opposite corners of an axis-aligned box in world coordinates. |

For centered shapes, supply the position separately using `Position3` from `@dark-star/transforms3` or a custom component. The plugin registers only geometry data. Your systems control how shapes move and how bounds are updated.

See the [geometry3 guide](https://ana73l.github.io/dark-star/plugins/geometry3/) for dimensions and coordinate conventions.

## License

[Apache-2.0](./LICENSE)
