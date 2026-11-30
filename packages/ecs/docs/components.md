# Components

A **component** describes a piece of state that can be attached to an [entity](entities.md). Components hold the information that [systems](systems.md) work on, such as position, velocity, or health. Each entity with a data component has its own values for the fields in that component's schema.

For example, a projectile and a platform can each carry `Position` and `Velocity`, so the same movement system can update both. Define each component once and reuse that definition when registering it, attaching it, or selecting it in a query.

## Structure-of-arrays components

The default **structure of arrays** (SoA) layout stores each field in its own contiguous typed array. Within a batch, `velocity.x[row]` and `velocity.y[row]` belong to the same entity. A gravity system that only changes vertical speed can walk the `y` array on its own.

```js
import { component, f32, query, write } from '@dark-star/ecs';

const Velocity = component({ x: f32, y: f32 });
const applyGravity = query()
	.with(Velocity)
	.select(write(Velocity))
	.system((rows) => {
		for (const [count, velocity] of rows) {
			for (let row = 0; row < count; row++) {
				velocity.y[row] -= 0.16;
			}
		}
	});
```

Choose field types for the values the component needs. `f32` stores a 32-bit float, `u32` stores an unsigned 32-bit integer, and `u64` stores an unsigned 64-bit integer exposed as a `bigint`. Loop up to the returned row count because the arrays can have room for future entities.

## Array-of-structs components

An **array of structs** (AoS) stores all of a component's fields together in one record per entity. Call `.asAoS()` to choose this layout. A cooldown system can then read the duration and elapsed time together through a row view.

```js
import { component, f32, query, write } from '@dark-star/ecs';

const Cooldown = component({ elapsed: f32, duration: f32 })
	.asAoS();
const advanceCooldowns = query()
	.with(Cooldown)
	.select(write(Cooldown))
	.system((rows) => {
		rows.each((cooldown) => {
			cooldown.elapsed = Math.min(cooldown.elapsed + 1 / 60, cooldown.duration);
		});
	});
```

`each()` offers the same field access for both layouts and works well for very small workloads. For large numeric loops, prefer SoA and [raw iteration](queries.md#iterate-batches), which accesses the field arrays directly. See [Binary schemas](../../schema/docs/Docs.md) for both layouts and the field types.

## Tags

A **tag** is a component that carries no field values. Its presence lets a query include or exclude an entity. Use `tag()` to define `Frozen`, for example, then exclude it from a query for active enemies.

```js
import { Entity, query, tag } from '@dark-star/ecs';

const Enemy = tag();
const Frozen = tag();

const activeEnemies = query()
	.with(Enemy)
	.without(Frozen)
	.select(Entity);
```

Attach `Frozen` to exclude an enemy, then detach it when the enemy thaws. Both operations are [structural commands](commands.md) because they change which components the enemy has. Tags add no argument to a spawn initializer.

## Singletons

A **singleton** is a component with one value per world. Systems access it as a parameter, so a vehicle system can read one `SpeedLimit` while its query selects the individual speeds of many vehicles. Declare the shared fields with `singleton(schema)`.

```js
import { component, f32, query, read, singleton, write } from '@dark-star/ecs';

const SpeedLimit = singleton({ max: f32 });
const Speed = component({ value: f32 });

const limitSpeed = query()
	.with(Speed)
	.select(write(Speed))
	.system([read(SpeedLimit)], (rows, limit) => {
		rows.each((speed) => {
			speed.value = Math.min(speed.value, limit.max);
		});
	});
```

Set the starting value through the [world builder](world.md#configure-the-builder). A system that changes the speed limit declares `write(SpeedLimit)` so the scheduler keeps it separate from readers. Use a [resource](resources.md) for instances with methods or dynamically sized data.

## Read and write component data

A movement system can read velocity while it writes position. Express that distinction in the selection with `read(Component)` and `write(Component)` so the scheduler can coordinate systems that touch the same data. Keep live views inside the callback and copy the field values needed later.

See [`component()`](https://ana73l.github.io/dark-star/api/dark-star/entities/functions/component/), [`tag()`](https://ana73l.github.io/dark-star/api/dark-star/entities/functions/tag/), and [`singleton()`](https://ana73l.github.io/dark-star/api/dark-star/entities/functions/singleton/) in the API Reference.
