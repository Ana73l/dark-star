# Components

A **component** describes a piece of state that can be attached to an [entity](entities.md). Components hold the information that [systems](systems.md) work on, such as position, velocity, or health. Each entity with a data component has its own values for the fields in that component's schema.

For example, a projectile and a platform can each carry `Position` and `Velocity`, so the same movement system can update both. Define each component once and reuse that definition when registering it, attaching it, or selecting it in a query.

## Supported component fields

Choose a field type for each property in a component's schema. For example, `f32` can hold a position coordinate, while `u64` can hold an entity ID.

| Field | Aliases | Value type | Minimum | Maximum |
| --- | --- | --- | --- | --- |
| `int8` | `i8` | `number` | -128 | 127 |
| `uint8` | `u8` | `number` | 0 | 255 |
| `int16` | `i16`, `short` | `number` | -32,768 | 32,767 |
| `uint16` | `u16`, `ushort` | `number` | 0 | 65,535 |
| `int32` | `i32`, `int` | `number` | -2,147,483,648 | 2,147,483,647 |
| `uint32` | `u32`, `uint` | `number` | 0 | 4,294,967,295 |
| `int64` | `i64`, `long` | `bigint` | -9,223,372,036,854,775,808 | 9,223,372,036,854,775,807 |
| `uint64` | `u64`, `ulong` | `bigint` | 0 | 18,446,744,073,709,551,615 |
| `float16` | `f16`, `half` | `number` | -65,504 | 65,504 |
| `float32` | `f32`, `float`, `number` | `number` | -3.4028234663852886e+38 | 3.4028234663852886e+38 |
| `float64` | `f64`, `double` | `number` | -1.7976931348623157e+308 | 1.7976931348623157e+308 |
| `boolean` | `bool` | `boolean` | `false` | `true` |
| `char8` | — | `string` | `\u0000` | `\u00FF` |
| `char16` | — | `string` | `\u0000` | `\uFFFF` |
| `string8(maxLength)` | — | `string` | 0 code units | `maxLength` code units |
| `string16(maxLength)` | — | `string` | 0 code units | `maxLength` code units |

The floating-point bounds are finite. Float fields also support `Infinity`, `-Infinity`, and `NaN`. Character fields store one UTF-16 code unit. The 8-bit text fields keep the low byte of each code unit, while the 16-bit fields keep the full code unit. For fixed-width strings, `maxLength` counts code units, the same units as JavaScript's `string.length`. See [Fields and schemas](../../schema/docs/Fields.md) for storage details.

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

Loop up to the returned row count because the arrays can have room for future entities.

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
		const max = limit.max;
		for (const [count, speed] of rows) {
			for (let row = 0; row < count; row++) {
				speed.value[row] = Math.min(speed.value[row], max);
			}
		}
	});
```

Set the starting value through the [world builder](world.md#configure-the-builder). Every world also provides [built-in singletons](world.md#built-in-singletons). A system that changes the speed limit declares `write(SpeedLimit)` so the scheduler keeps it separate from readers. Use a [resource](resources.md) for instances with methods or dynamically sized data.

## Read and write component data

A movement system can read velocity while it writes position. Express that distinction in the selection with `read(Component)` and `write(Component)` so the scheduler can coordinate systems that touch the same data. Keep live views inside the callback and copy the field values needed later.

## Component metadata

Chain `.meta()` to describe a component for an inspector or editor. Use a package-qualified `name` for identification in code and diagnostics, a `displayName` for the label shown in tools, and a `description` to explain what the component stores. Each field is optional.

```js
import { component, u32 } from '@dark-star/ecs';

const Health = component({ current: u32, max: u32 })
	.meta({
		name: '@example/game/Health',
		displayName: 'Health',
		description: 'Stores the current and maximum hit points of an entity.'
	});
```

The metadata lives on the descriptor and is shared by all entities that carry it. Tags and singletons support the same fields. Converting between SoA and AoS preserves the metadata.
