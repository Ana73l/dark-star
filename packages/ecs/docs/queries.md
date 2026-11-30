# Queries

A **query** finds entities that meet a set of conditions, such as having a component or a relationship to another entity. Queries let [systems](systems.md) work on matching groups without knowing their entity IDs in advance.

Use `query()` to define the conditions and `select()` to choose the data to read or write. The resulting **selector** combines both. For example, movement and rendering can match the same entities while selecting different data from them.

## Match component combinations

Players and non-player characters can share a movement filter if both have the required data. A filter can require several components, accept alternatives, or exclude a tag such as `Paused`.

| Filter | Matches |
| --- | --- |
| `with(A, B)` | Entities that have both components. |
| `withAny(A, B)` | Entities that have at least one of the components. |
| `without(A, B)` | Entities that have neither component. |

The display selector reads positions and IDs, while movement selects the same entities and writes positions using their velocities.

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

Adding a filter term returns a new builder, so more specific filters can branch from `movers` without changing the selectors already created from it.

## Read optional data

A selectable entity might have a call sign, a display name, or both. Use `withAny()` to accept either component, then handle `undefined` in the selection for any component the match lacks.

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

For a handful of rechargeable items, `each()` keeps the update easy to read by passing one row view at a time. It works with both storage layouts. Use batch iteration once the work involves many entities.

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

When a movement system updates thousands of positions, iterate results in batches so the inner loop can index the field arrays directly. Each `for...of` step returns the live row count followed by columns in selection order. The [movement selector](#match-component-combinations) puts positions before velocities. Use the count as the loop limit because a buffer can have capacity beyond its live rows.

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

A tracking system can report IDs for players and enemies separately. Pass two selectors as parameters so each group keeps its own filter and the scheduler can account for access from both selections.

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

A tile cache can skip groups of tiles whose geometry and material stayed the same. The ECS stores entities in groups called **pages**, and a change filter compares a page's component revisions with the system's last successful run. The filter can watch a component even when the selector asks only for IDs.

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

The first run can find changed pages, while the unchanged filter needs a previous run for comparison. Visiting a page with write access can mark it as changed even if the callback leaves its values alone. Adds and removals can also change a page's revision. The result includes every matching row on that page, so compare individual values when the application needs to know which entity changed.

## Select from an archetype

A renderer can start with the same [archetype](archetypes.md#select-entities-with-an-archetype) used to create map markers. Use `Archetype.select()` to match every entity with those components, or use `Archetype.query()` to start with the same requirements and add more terms.

See [`query()`](https://ana73l.github.io/dark-star/api/dark-star/ecs/functions/query/), [`QueryBuilder`](https://ana73l.github.io/dark-star/api/dark-star/ecs/classes/querybuilder/), and [`QuerySelector`](https://ana73l.github.io/dark-star/api/dark-star/ecs/classes/queryselector/) in the API Reference.
