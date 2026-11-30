# Components

Components define the data and capabilities an entity can have. An entity can have a `Position` and a `Velocity`, or a `Position` by itself. Queries can require either combination. Reuse the same component definition anywhere it is queried, spawned, or attached.

## Structure-of-arrays components

`component(schema)` creates a structure-of-arrays (SoA) component by default. Each field has its own typed array. Use SoA when a system sweeps the same fields across many entities. This system lowers the vertical velocity of every matching entity and touches only the `y` column.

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

Numeric field types specify the stored width. `f32` stores a 32-bit float, `u32` stores an unsigned 32-bit integer, and `u64` stores a `bigint`. Iterate up to the batch's live count. The allocated column can have room for additional rows.

## Array-of-structs components

Call `.asAoS()` to keep an entity's fields together in one record. This example updates a small set of cooldowns. It reads the duration and elapsed time together through a view of each row.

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

`each()` works with both layouts. Use it for very small workloads. For large numeric loops, prefer SoA and [raw iteration](queries.md#iterate-batches) over the typed arrays. See [Binary schemas](../../schema/docs/Docs.md) for both layouts and the field types.

## Tags

Use `tag()` for membership without a data payload. Include tags in filters. Select data from the components a system needs to access.

```js
import { Entity, query, tag } from '@dark-star/ecs';

const Enemy = tag();
const Frozen = tag();

const activeEnemies = query()
	.with(Enemy)
	.without(Frozen)
	.select(Entity);
```

A freezing effect can attach `Frozen` to temporarily exclude an enemy from this selector. A thawing effect can detach it. Both are [structural commands](commands.md). A tag contributes no initializer argument when spawning.

## Singletons

Use `singleton(schema)` for one typed value per world. A maximum speed, game clock, or match score can be shared by many systems. Declare its access as a system parameter.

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

Set the starting value through the [world builder](world.md#configure-the-builder). Use `write(SpeedLimit)` in the system that updates it. The scheduler orders that writer separately from readers. A [resource](resources.md) suits instances with methods or dynamically sized data.

## Read and write component data

Select `read(Component)` for data a system inspects and `write(Component)` for data it changes. Both make the access visible to scheduling. Keep live views inside the callback and copy any field values that need to outlive it.

See [`component()`](https://ana73l.github.io/dark-star/api/dark-star/ecs/functions/component/), [`tag()`](https://ana73l.github.io/dark-star/api/dark-star/ecs/functions/tag/), and [`singleton()`](https://ana73l.github.io/dark-star/api/dark-star/ecs/functions/singleton/) in the API Reference.
