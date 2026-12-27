# @dark-star/kinematics2

2D velocity, acceleration, and movement systems for Dark Star ECS.

## Install

Add the plugin to a project that already uses `@dark-star/ecs` and `@dark-star/transforms2`.

```sh
npm install @dark-star/kinematics2
```

```sh
pnpm add @dark-star/kinematics2
```

## Usage

Add `Transforms2` to register `Position2`, or register `Position2` directly if the world only needs positions. `Kinematics2` registers `Velocity2` and `Acceleration2` and runs both movement systems in `Tick`.

```js
import { EntityCommands, createWorld } from '@dark-star/ecs';
import { Acceleration2, Kinematics2, Velocity2 } from '@dark-star/kinematics2';
import { Position2, Transforms2 } from '@dark-star/transforms2';

const world = await createWorld()
	.addPlugin(Transforms2)
	.addPlugin(Kinematics2)
	.build();

await world.execute([EntityCommands], (commands) => {
	commands.spawn([Position2, Velocity2, Acceleration2], (position, velocity, acceleration) => {
		position.y = 10;
		velocity.x = 4;
		acceleration.y = -9.81;
	});
});

await world.tick(1 / 60);
```

## Components

Use the same coordinate frame and distance unit for position, velocity, and acceleration.

| Component | Float32 fields | Meaning |
| --- | --- | --- |
| `Velocity2` | `x`, `y` | Velocity along each axis in distance units per second. |
| `Acceleration2` | `x`, `y` | Acceleration along each axis in distance units per second squared. |

## Systems

- `applyAcceleration2` updates velocity for entities with `Velocity2` and `Acceleration2`.
- `integrateVelocity2` then moves entities with `Position2` and `Velocity2` using their current velocity.

Both systems use `Time.deltaSeconds` and can process independent query batches in parallel. See the [plugin documentation](https://ana73l.github.io/dark-star/plugins/kinematics2/) for fields and system access.

## License

[Apache-2.0](./LICENSE)
