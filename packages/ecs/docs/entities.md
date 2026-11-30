# Entities

An **entity** is an individual thing the ECS tracks in a [world](world.md), such as a player, a projectile, or a spawn point. The world identifies it with a 64-bit `EntityId`, represented as a JavaScript `bigint`, and stores its state in [components](components.md).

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

A battery warning needs to identify the entity whose charge is low. Include the built-in `Entity` component in the selection to get its read-only ID alongside the battery view. Every entity has an ID, so the filter only needs to require `Battery`.

```js
import { Entity, component, f32, query, read } from '@dark-star/ecs';

const Battery = component({ charge: f32 });
const reportLowBattery = query()
	.with(Battery)
	.select(Entity, read(Battery))
	.system((rows) => {
		rows.each(({ id }, battery) => {
			if (battery.charge < 20) {
				console.log('Low battery:', id);
			}
		});
	});
```

The row view exposes the ID as `entity.id`. In batch iteration, the `Entity` selection is a column of IDs.

## Keep a reference across callbacks

Keep an entity ID when one callback chooses a drone and another inspects it later. An `EntityId` is a `bigint` from the world that created it, and it can be stored in a `u64` field. Register the `DroneSelection` singleton with `NIL_ID` as its initial value to represent an empty selection.

```js
import { Entity, NIL_ID, component, entityLookup, f32, query, read, singleton, system, u64, write } from '@dark-star/ecs';

const Battery = component({ charge: f32 });
const DroneSelection = singleton({ id: u64 });
const batteries = entityLookup(read(Battery));

const selectLowBatteryDrone = query()
	.with(Battery)
	.select(Entity, read(Battery))
	.system([write(DroneSelection)], (rows, selection) => {
		selection.id = NIL_ID;
		rows.each((entity, battery) => {
			if (selection.id === NIL_ID && battery.charge < 20) {
				selection.id = entity.id;
			}
		});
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

Keep the complete ID when saving a reference. It includes a generation counter that lets the world distinguish a destroyed entity from a new entity that reuses its storage slot. `lookup.exists(id)` checks whether the entity is still alive, while `lookup.has(id, Component)` also checks for the component. `lookup.get()` returns `null` if the entity is gone or its battery was removed. Keep a returned view inside the callback.

## Destroy an entity

When an effect reaches the end of its lifetime, pass its ID to `commands.destroy()`. The system can continue reading the current query results because destruction takes effect when the world applies the command.

```js
import { Entity, EntityCommands, component, f32, query, read } from '@dark-star/ecs';

const Lifetime = component({ seconds: f32 });
const removeExpired = query()
	.with(Lifetime)
	.select(Entity, read(Lifetime))
	.system([EntityCommands], (rows, commands) => {
		rows.each(({ id }, lifetime) => {
			if (lifetime.seconds <= 0) {
				commands.destroy(id);
			}
		});
	});
```

The ID stops resolving after the command commits. Use [relationships](relationships.md) to link entities and [queries](queries.md) to process a group. See [`Entity`](https://ana73l.github.io/dark-star/api/dark-star/entities/variables/entity/) and [`entityLookup()`](https://ana73l.github.io/dark-star/api/dark-star/ecs/functions/entitylookup/) in the API Reference.
