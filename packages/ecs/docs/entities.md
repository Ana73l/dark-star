# Entities

An **entity** is an individual thing the ECS tracks in a [world](world.md), such as a player, a projectile, or a spawn point. The world stores the entity's state in [components](components.md) and identifies it with a 64-bit `EntityId`, a JavaScript `bigint` that packs an index and a generation counter into one value.

An entity keeps the same ID throughout its lifetime. Its components determine which [queries](queries.md) match it, so removing a drone's `Flying` tag takes it out of flight queries while leaving its position and battery charge available to other systems.

## Create an entity

A new drone needs a `Drone` tag and an initial battery charge. Pass both components to `commands.spawn()` and set the charge in the initializer, which receives a writable view for each component that stores data. The tag marks the entity as a drone, so the initializer only needs a battery view.

```js
import { EntityCommands, component, f32, system, tag } from '@dark-star/ecs';

const Drone = tag();
const Battery = component({ charge: f32 });

const spawnDrone = system([EntityCommands], (commands) => {
	commands.spawn([Drone, Battery], (battery) => {
		battery.charge = 75;
	});
});
```

The initializer prepares the values immediately. The entity becomes visible to queries once the world applies the queued spawn. See [Commands](commands.md) for temporary IDs, bulk creation, and when changes become visible.

## Read entity IDs

A battery warning needs both the charge and the ID of the entity it belongs to. Select the built-in `Entity` component alongside `Battery` to read both in the same batch. Every entity has an ID, so the query only needs to filter for `Battery`.

```js
import { Entity, component, f32, query, read } from '@dark-star/ecs';

const Battery = component({ charge: f32 });
const reportLowBattery = query()
	.with(Battery)
	.select(Entity, read(Battery))
	.system((batches) => {
		for (const [count, ids, battery] of batches) {
			for (let row = 0; row < count; row++) {
				if (battery.charge[row] < 20) {
					console.log('Low battery:', ids[row]);
				}
			}
		}
	});
```

In each batch, `ids[row]` and `battery.charge[row]` refer to the same entity. Iterate up to `count` to visit the occupied rows. Prefer this raw iteration pattern for performance-sensitive queries because the loop reads the columns directly. See [Iterate batches](queries.md#iterate-batches).

## Inspect an ID

The **index** is the number the world uses to look up an entity. If a new entity reuses that index, the **generation** lets the world distinguish the new ID from the old one. Apply `getIndex()` and `getGeneration()` to an ID from the batch to inspect these parts. Both return numbers, while the full ID is a `bigint`.

```js
import { Entity, getGeneration, getIndex, query, tag } from '@dark-star/ecs';

const Drone = tag();
const logDroneIds = query()
	.with(Drone)
	.select(Entity)
	.system((batches) => {
		for (const [count, ids] of batches) {
			for (let row = 0; row < count; row++) {
				const id = ids[row];
				console.log('Drone:', { id, index: getIndex(id), generation: getGeneration(id) });
			}
		}
	});
```

A relationship such as `DockedTo(stationId)` has a separate **pair ID** that stores the relationship type's index and the target's index. When inspecting a pair ID, call `isPair()` to recognize its format, then use `getPairRelationIndex()` and `getPairTargetIndex()` to read the two indices.

## Keep a reference across systems

Save the full entity ID when one system chooses a drone and another needs to read its battery. Store the ID in a `u64` field and register the `DroneSelection` singleton with `NIL_ID` as its initial value. The ID can outlive the entity, so the system that reads the selection resolves it when it runs.

```js
import { Entity, NIL_ID, component, entityLookup, f32, query, read, singleton, system, u64, write } from '@dark-star/ecs';

const Battery = component({ charge: f32 });
const DroneSelection = singleton({ id: u64 });
const batteries = entityLookup(read(Battery));

const selectLowBatteryDrone = query()
	.with(Battery)
	.select(Entity, read(Battery))
	.system([write(DroneSelection)], (batches, selection) => {
		for (const [count, ids, battery] of batches) {
			for (let row = 0; row < count; row++) {
				if (battery.charge[row] < 20) {
					selection.id = ids[row];
					return;
				}
			}
		}
		selection.id = NIL_ID;
	});

const inspectSelection = system(
	[read(DroneSelection), batteries],
	(selection, lookup) => {
		if (selection.id !== NIL_ID) {
			const battery = lookup.get(selection.id, Battery);
			if (battery) {
				console.log('Selected drone charge:', battery.charge);
			}
		}
	}
)
	.after(selectLowBatteryDrone);
```

Resolve the ID in the world that issued it. `lookup.get(id, Battery)` returns `null` if the entity has been destroyed or its battery was removed, so the system reads the charge only when the lookup succeeds. Use `lookup.exists(id)` to check whether the entity is alive, or `lookup.has(id, Battery)` to check for the component. Use the returned view within that system run.

## Destroy an entity

When an effect reaches the end of its lifetime, pass its ID to `commands.destroy()`. The system can continue reading the current query results because destruction takes effect when the world applies the command.

```js
import { Entity, EntityCommands, component, f32, query, read } from '@dark-star/ecs';

const Lifetime = component({ seconds: f32 });
const removeExpired = query()
	.with(Lifetime)
	.select(Entity, read(Lifetime))
	.system([EntityCommands], (batches, commands) => {
		for (const [count, ids, lifetime] of batches) {
			for (let row = 0; row < count; row++) {
				if (lifetime.seconds[row] <= 0) {
					commands.destroy(ids[row]);
				}
			}
		}
	});
```
