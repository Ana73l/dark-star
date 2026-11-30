# Queries

A query finds entities with the components you ask for. Build the filter with `query()`, then use `select()` to choose the data your code gets back. Two systems can use the same filter while selecting different fields or asking for different access.

## Match component combinations

| Filter | Matches |
| --- | --- |
| `with(A, B)` | Entities that have both components. |
| `withAny(A, B)` | Entities that have at least one of the components. |
| `without(A, B)` | Entities that have neither component. |

Find players or non-player characters that can move. The first selector reads their positions for display. The second declares the data the movement system needs.

```js
import { Entity, component, f32, query, read, tag, write } from '@dark-star/ecs';

const Position = component({ x: f32 });
const Velocity = component({ x: f32 });
const Player = tag();
const Npc = tag();
const Paused = tag();

const movers = query()
	.with(Position, Velocity)
	.withAny(Player, Npc)
	.without(Paused);
const displayPositions = movers.select(Entity, read(Position));
const movement = movers.select(write(Position), read(Velocity));
```

Tags help decide which entities match. The selection contains the data the system will use. Adding a filter returns a new builder so selectors made from the original builder keep working as before.

## Read optional data

An entity that matches `withAny()` may have only one of the listed components. A selected component it lacks is `undefined`. This example prints labels for a small group of selectable entities.

```js
import { Entity, component, query, read, string8, tag } from '@dark-star/ecs';

const Selectable = tag();
const CallSign = component({ text: string8(16) });
const DisplayName = component({ text: string8(32) });

const reportNames = query()
	.with(Selectable)
	.withAny(CallSign, DisplayName)
	.select(Entity, read(CallSign), read(DisplayName))
	.system((rows) => {
		rows.each(({ id }, callSign, name) => {
			console.log(id, callSign?.text ?? name?.text);
		});
	});
```

For batch iteration, the optional column is absent for the whole batch when its component is missing.

## Iterate row views

Use `each()` only for very small workloads. This example updates a few rechargeable items using one view per entity. The same row-view style works with both storage layouts.

```js
import { component, f32, query, write } from '@dark-star/ecs';

const Charge = component({ current: f32, capacity: f32 })
	.asAoS();
const recharge = query()
	.with(Charge)
	.select(write(Charge))
	.system((rows) => {
		rows.each((charge) => {
			charge.current = Math.min(charge.current + 1, charge.capacity);
		});
	});
```

Keep a row view within its callback. Copy field values if the application needs to retain a snapshot.

## Iterate batches

Prefer raw iteration for large updates. A `for...of` loop gives you one batch at a time. The first value is the number of live rows. The following values are the selected columns, in the order you selected them. For SoA components, index the field arrays directly. This example uses the `movement` selector from [Match component combinations](#match-component-combinations).

```js
const move = movement.system((rows) => {
	for (const [count, positions, velocities] of rows) {
		for (let row = 0; row < count; row++) {
			positions.x[row] += velocities.x[row];
		}
	}
});
```

## Inject more than one selector

Pass selectors as parameters when a system needs to find two different groups. Here one system prints IDs for a few tracked players and enemies. The two groups have their own filters.

```js
import { Entity, query, system, tag } from '@dark-star/ecs';

const Player = tag();
const Enemy = tag();
const players = query()
	.with(Player)
	.select(Entity);
const enemies = query()
	.with(Enemy)
	.select(Entity);

const reportActors = system([players, enemies], (playerRows, enemyRows) => {
	playerRows.each(({ id }) => {
		console.log('Player:', id);
	});
	enemyRows.each(({ id }) => {
		console.log('Enemy:', id);
	});
});
```

The scheduler sees the access for each injected selector. Use declared [relationship selectors](relationships.md#bind-a-target-at-runtime) to find connected entities at runtime.

## Filter changed pages

The ECS stores entities in groups called pages. Change filters find pages that may have changed since this system last finished successfully. A filter can watch a component even if the system only asks for entity IDs.

| Filter | Use case |
| --- | --- |
| `withChanged(A, B)` | Require both components and visit pages where both may have changed. |
| `withAnyChanged(A, B)` | Visit a page when either of the present watched components may have changed. Combine with `with(A, B)` when both must be present. |
| `withoutChanged(A)` | Require the component and visit pages that stayed unchanged since the previous observation. |

This observer asks for the IDs of tiles whose geometry or material may have changed. It can use the IDs to schedule cache work without requesting writable views.

```js
import { Entity, component, query, u32 } from '@dark-star/ecs';

const Geometry = component({ version: u32 });
const Material = component({ index: u32 });
const invalidateTiles = query()
	.with(Geometry, Material)
	.withAnyChanged(Geometry, Material)
	.select(Entity)
	.system((rows) => {
		for (const [count, ids] of rows) {
			for (let row = 0; row < count; row++) {
				console.log('Tile needs a refresh:', ids[row]);
			}
		}
	});
```

The first run can find changed pages. The unchanged filter needs a previous run to compare with. Asking for write access counts as a possible change, as does adding or removing a row. The result includes all matching rows in the page. Compare individual values when you need to know which entity actually changed.

## Select from an archetype

An [archetype](archetypes.md#select-entities-with-an-archetype) can create the same kind of selector. Use `Archetype.select()` for the base filter or `Archetype.query()` to add terms.

See [`query()`](https://ana73l.github.io/dark-star/api/dark-star/ecs/functions/query/), [`QueryBuilder`](https://ana73l.github.io/dark-star/api/dark-star/ecs/classes/querybuilder/), and [`QuerySelector`](https://ana73l.github.io/dark-star/api/dark-star/ecs/classes/queryselector/) in the API Reference.
