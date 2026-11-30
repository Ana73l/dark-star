# Entities

An entity is an ID in a world. Its component set determines which systems find it. Adding or removing components changes how an entity participates in a simulation while preserving its identity.

## Create an entity

Use `EntityCommands` to queue a spawn. The initializer receives a writable view for each supplied data component. This system queues a drone with an initial battery charge.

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

The world makes the entity visible when it applies the command. See [Commands](commands.md) for temporary IDs, bulk creation, and when changes become visible.

## Read entity IDs

The built-in `Entity` component is available to every selector. Its IDs are read-only. Select it alongside the data needed for a decision, or select it alone for work that only needs IDs.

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

Store the ID when later work needs to address the same entity. This selection system chooses a low-battery drone and stores its ID in a resource. The inspection system looks up that entity after selection. It checks for a missing component or a destroyed entity through the result of `get()`.

<!-- language-tabs -->

#### JavaScript

```js
import { Entity, component, entityLookup, f32, query, read, resource, system, write } from '@dark-star/ecs';

const Battery = component({ charge: f32 });
const DroneSelection = resource(() => ({ id: undefined }));
const batteries = entityLookup(read(Battery));

const selectLowBatteryDrone = query()
	.with(Battery)
	.select(Entity, read(Battery))
	.system([write(DroneSelection)], (rows, selection) => {
		selection.id = undefined;
		rows.each((entity, battery) => {
			if (selection.id === undefined && battery.charge < 20) {
				selection.id = entity.id;
			}
		});
	});

const inspectSelection = system(
	[read(DroneSelection), batteries],
	(selection, lookup) => {
		if (selection.id !== undefined) {
			const battery = lookup.get(selection.id, Battery);
			if (battery) {
				console.log('Selected drone charge:', battery.charge);
			}
		}
	}
)
	.after(selectLowBatteryDrone);
```

#### TypeScript

```ts
import { Entity, component, entityLookup, f32, query, read, resource, system, write } from '@dark-star/ecs';
import type { EntityId } from '@dark-star/ecs';

const Battery = component({ charge: f32 });
const DroneSelection = resource((): { id: EntityId | undefined } => ({ id: undefined }));
const batteries = entityLookup(read(Battery));

const selectLowBatteryDrone = query()
	.with(Battery)
	.select(Entity, read(Battery))
	.system([write(DroneSelection)], (rows, selection) => {
		selection.id = undefined;
		rows.each((entity, battery) => {
			if (selection.id === undefined && battery.charge < 20) {
				selection.id = entity.id;
			}
		});
	});

const inspectSelection = system(
	[read(DroneSelection), batteries],
	(selection, lookup) => {
		if (selection.id !== undefined) {
			const battery = lookup.get(selection.id, Battery);
			if (battery) {
				console.log('Selected drone charge:', battery.charge);
			}
		}
	}
)
	.after(selectLowBatteryDrone);
```

<!-- /language-tabs -->

An `EntityId` is a `bigint` that belongs to the world that created it. Keep the whole ID. Part of it, called the generation, helps tell an old entity apart from a new one that reuses the same slot. Use `lookup.exists(id)` to check whether the entity is still alive and `lookup.has(id, Component)` to check whether it has a component.

## Destroy an entity

Address the entity by ID and queue destruction. This system removes effects whose lifetime has expired.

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

The ID stops resolving after the command commits. Use [relationships](relationships.md) to link entities and [queries](queries.md) when work processes a group. See [`Entity`](https://ana73l.github.io/dark-star/api/dark-star/ecs/variables/entity/) and [`entityLookup()`](https://ana73l.github.io/dark-star/api/dark-star/ecs/functions/entitylookup/) in the API Reference.
