# Reactive systems

A **reactive system** runs when an entity gains or loses a component. For example, a player should start with full health when it spawns. Running that initialization every tick would undo any damage the player takes. A reactive system can initialize health once, when the world first attaches the component.

Finish a [query](../queries.md) with `added()` or `removed()` and register the resulting `ReactiveSystem` with [`registerSystem()`](../world.md#configure-the-builder). The world runs the callback on the main thread when it commits [commands](../commands.md), including commands from workers and [startup systems](../world.md#startup-systems).

## Initialize an added component

A player and a destructible wall can both have health. The `Player` filter keeps the wall's initial health intact, while the callback sets the player's current health to its maximum.

```js
import { component, query, tag, u32 } from '@dark-star/ecs';

const Player = tag();
const Health = component({ current: u32, max: u32 });

const initializeHealth = query()
	.with(Player)
	.added(Health, (entity, health) => {
		health.current = health.max;
	});
```

The first argument is the full [entity ID](../entities.md). The second is a writable view of the newly attached component, including any values supplied by the spawn initializer or attachment. Keep the view inside the callback because the ECS reuses it for subsequent entities. Copy individual values when they need to outlive the callback.

A [tag](../components.md) has no fields, so its callback receives just the entity ID. Without a filter, `query().added(Player, callback)` runs for every entity that gains the tag.

## Handle removal and destruction

A targeting system might remember which enemy the player selected. Once that enemy loses its `Targetable` tag or leaves the world, the selection should clear even if the entity no longer exists.

```js
import { NIL_ID, query, singleton, tag, u64 } from '@dark-star/ecs';

const Targetable = tag();
const Selection = singleton({ target: u64 });

const clearSelection = query()
	.removed(Targetable, [Selection], (entity, selection) => {
		if (selection.target === entity) {
			selection.target = NIL_ID;
		}
	});
```

Removal passes the original ID, including its generation. By the time the callback runs, the previous row may already belong to another entity. Removal therefore supplies no component view. If the callback needs other components, use an [entity lookup](parameters.md) and handle a missing entity.

Destroying an entity removes its components. Disposing the entire world skips reactive callbacks, so use [world cleanup](../world.md#cleanup) for resources that must be released at shutdown.

When a [relationship uses `.destroyWithTarget()`](../relationships.md#destroy-parts-with-their-owner), destroying its target also triggers removals for each owned entity. Each removed pair supplies the original target ID. Treat it as an identifier for the old link and check that the target still exists before reading its components.

## Match a structural change

The watched component determines when the callback can run. Filters narrow down which entities qualify. For `query().with(Player).added(Health, callback)`, the order in which the components become present matters.

| Committed change | Does the callback run? |
| --- | --- |
| Spawn an entity with both components | Yes, after initialization. |
| Attach `Health` to an existing player | Yes, even when the same commit also adds `Player`. |
| Attach `Player` to an entity that already has `Health` | No, the entity already had health. |
| Change a field or attach new data to an existing `Health` | No, the component stayed attached. |
| Attach and detach a previously missing `Health` in one command batch | No, the combined edit leaves it absent. |

An addition checks the **resulting component set**, while a removal checks the **previous component set**. If an enemy loses both `Enemy` and `Health` in one edit, `query().with(Enemy).removed(Health, callback)` still matches.

Use `with()`, `withAny()` and `without()` for component and direct pair filters. Graph joins and multi-hop traversal require a separate selector. Page change filters such as `withChanged()` belong to scheduled queries because they track writes between observations.

## Watch a relationship

A docking link identifies both the ship and the station. When the link carries a berth number, the addition receives the ship ID, the writable link data and the station ID, in that order.

```js
import { WILDCARD_ID, query, relationship, resource, u32 } from '@dark-star/ecs';

const DockedAt = relationship({ berth: u32 })
	.exclusive();
const Arrivals = resource(() => new Map());

const recordArrival = query()
	.added(DockedAt(WILDCARD_ID), [Arrivals], (ship, dock, station, arrivals) => {
		arrivals.set(ship, { station, berth: dock.berth });
	});

const recordDeparture = query()
	.removed(DockedAt(WILDCARD_ID), [Arrivals], (ship, station, arrivals) => {
		if (arrivals.get(ship)?.station === station) {
			arrivals.delete(ship);
		}
	});
```

A wildcard matches each changed pair separately. Replacing an [exclusive target](../relationships.md#keep-one-target-per-entity) removes the old link and adds a new one. Checking the station before deleting the arrival keeps the new record intact regardless of which handler runs first.

If a station disappears during the same commit, callbacks depend on which edit the registry applies first. Destroying the station first skips the pending link, so neither callback runs for it. If the ship docks first, cleanup removes the link before callbacks run. Only `removed()` runs, with the station's original ID.

| Watched component | `added()` arguments | `removed()` arguments |
| --- | --- | --- |
| Data component | `entity, data` | `entity` |
| Tag | `entity` | `entity` |
| Relationship with data | `entity, data, target` | `entity, target` |
| Relationship without data | `entity, target` | `entity, target` |

## Queue follow-up commands

A new player might need an inventory, and each new inventory might need a starting number of slots. Keep those rules separate so a chest can use the same inventory initialization.

```js
import { EntityCommands, component, query, tag, u32 } from '@dark-star/ecs';

const Player = tag();
const Inventory = component({ slots: u32 });

const giveInventory = query()
	.without(Inventory)
	.added(Player, [EntityCommands], (entity, commands) => {
		commands.attach(entity, Inventory);
	});

const initializeInventory = query()
	.added(Inventory, (entity, inventory) => {
		inventory.slots = 12;
	});
```

The world applies the current round of commands before invoking any callback. A selector injected into `giveInventory` can therefore see every player from the same spawn batch. Adding the inventory queues another round within the same commit. The world finishes that round and runs `initializeInventory` before it publishes the result to workers.

Callbacks for the same transition run in registration order. Field writes are visible immediately to later callbacks, while structural edits wait for the next round. Queue edits through `EntityCommands` because changing the registry directly bypasses this delivery mechanism. Calling `commit()` inside a callback attempts to start a second commit while the first one is still running.

A callback that removes a tag can accidentally trigger another callback that adds it back. The world stops a commit that would require more than 64 rounds. When a callback fails, earlier changes remain applied and pending follow-up commands are discarded.

## Supply system parameters

Pass an optional tuple of [system parameters](parameters.md) between the watched component and the callback. The world resolves these parameters once and appends their values after the arguments in the table. Bare singletons and resources are writable. Use `read()` for a read-only view. A resource partition invokes the callback once per partition for each matching change, in order on the main thread.

Callbacks must finish synchronously. For asynchronous work, queue a request in a resource or emit an event and let a scheduled system process it. Use [`world.systems.disable()` and `enable()`](../world.md#system-controls) to suspend and restore delivery. Changes that occurred while the system was disabled are skipped.
