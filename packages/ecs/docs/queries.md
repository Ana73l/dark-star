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

A vehicle can have a battery, a fuel tank, or both. Use `withAny()` to match either component. This report shows the battery percentage when available and falls back to the fuel percentage.

```js
import { Entity, component, query, read, u8 } from '@dark-star/ecs';

const Battery = component({ percent: u8 });
const Fuel = component({ percent: u8 });

const reportEnergy = query()
	.withAny(Battery, Fuel)
	.select(Entity, read(Battery), read(Fuel))
	.system((rows) => {
		for (const [count, ids, battery, fuel] of rows) {
			for (let row = 0; row < count; row++) {
				const percent = battery?.percent[row] ?? fuel?.percent[row];
				console.log('Energy remaining:', ids[row], percent);
			}
		}
	});
```

When a matching batch lacks a selected component, its column is `undefined` for the entire batch.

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

## Iterate row views

An editor can read the names and health of a handful of selected entities through `each()`. The callback runs once per matching entity and receives its views in selection order. The same property access works with both storage layouts, so this system can read an AoS name and SoA health together.

```js
import { component, f32, query, read, string8, tag } from '@dark-star/ecs';

const Selected = tag();
const Name = component({ text: string8(24) })
	.asAoS();
const Health = component({ current: f32, max: f32 });

const reportSelection = query()
	.with(Selected, Name, Health)
	.select(read(Name), read(Health))
	.system((rows) => {
		rows.each((name, health) => {
			console.log(`${name.text}: ${health.current}/${health.max}`);
		});
	});
```

Use each view within its callback and copy any field values the application needs to keep. Prefer [batch iteration](#iterate-batches) for systems that process many entities.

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

const reportActors = system([players, enemies], (playerBatches, enemyBatches) => {
	for (const [count, ids] of playerBatches) {
		for (let row = 0; row < count; row++) {
			console.log('Player:', ids[row]);
		}
	}

	for (const [count, ids] of enemyBatches) {
		for (let row = 0; row < count; row++) {
			console.log('Enemy:', ids[row]);
		}
	}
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

A minimap can reuse the [archetype](archetypes.md#select-entities-with-an-archetype) that spawns checkpoints. `Checkpoint.select()` matches entities with both `Position` and `CheckpointTag`, including checkpoints that carry additional components. Use `.query()` to start with the same requirements and add filters before selecting fields.

```js
import { archetype, component, f32, read, tag } from '@dark-star/ecs';

const Position = component({ x: f32, y: f32 });
const CheckpointTag = tag();
const Hidden = tag();
const Checkpoint = archetype(Position, CheckpointTag);

const checkpointPositions = Checkpoint.select(read(Position));
const visibleCheckpointPositions = Checkpoint
	.query()
	.without(Hidden)
	.select(read(Position));
```

Both selectors expose read-only positions. The minimap uses `visibleCheckpointPositions` to skip checkpoints marked with `Hidden`.

See [`query()`](https://ana73l.github.io/dark-star/api/dark-star/ecs/functions/query/), [`QueryBuilder`](https://ana73l.github.io/dark-star/api/dark-star/ecs/classes/querybuilder/), and [`QuerySelector`](https://ana73l.github.io/dark-star/api/dark-star/ecs/classes/queryselector/) in the API Reference.
