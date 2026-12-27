# @dark-star/kinematics3

3D velocity, acceleration, and movement systems for Dark Star ECS. Add the plugin to move entities using the world’s simulation step.

## Install

Add the plugin to a project that already uses `@dark-star/ecs` and `@dark-star/transforms3`.

```sh
npm install @dark-star/kinematics3
```

```sh
pnpm add @dark-star/kinematics3
```

## Usage

Add `Transforms3` to register `Position3`, or register `Position3` directly if the world only needs positions. `Kinematics3` registers `Velocity3` and `Acceleration3` and runs both movement systems in `Tick`.

```js
import { EntityCommands, createWorld } from '@dark-star/ecs';
import { Acceleration3, Kinematics3, Velocity3 } from '@dark-star/kinematics3';
import { Position3, Transforms3 } from '@dark-star/transforms3';

const world = await createWorld()
	.addPlugin(Transforms3)
	.addPlugin(Kinematics3)
	.build();

await world.execute([EntityCommands], (commands) => {
	commands.spawn([Position3, Velocity3, Acceleration3], (position, velocity, acceleration) => {
		position.y = 10;
		velocity.x = 4;
		acceleration.y = -9.81;
	});
});

await world.tick(1 / 60);
```

## Components

Use the same coordinate frame and distance units for position, velocity, and acceleration.

| Component | Float32 fields | Meaning |
| --- | --- | --- |
| `Velocity3` | `x`, `y`, `z` | Velocity along each axis in distance units per second. |
| `Acceleration3` | `x`, `y`, `z` | Acceleration along each axis in distance units per second squared. Values persist until a system changes them. |

## Systems

- `applyAcceleration3` adds `Acceleration3 × deltaSeconds` to `Velocity3` on entities with both components.
- `integrateVelocity3` adds `Velocity3 × deltaSeconds` to `Position3` on entities with both components. Entities with velocity alone can move without an acceleration component.

Acceleration runs first so the position update uses the new velocity. Both systems read the built-in `Time` singleton and can process independent batches in parallel.

## License

[Apache-2.0](./LICENSE)
