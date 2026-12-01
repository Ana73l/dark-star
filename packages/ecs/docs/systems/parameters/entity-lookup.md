# Entity lookup

An **entity lookup** gives a system access to selected components by entity ID. Use it when the application already knows which entity it needs, such as the unit selected in an inspector or the target named in a damage event.

## Read a selected entity

Store the selected unit's full ID in a singleton and declare access to `Health` inside `entityLookup()`. The callback receives a lookup that can resolve that component for the selected ID. Initialize `SelectedUnit` with `{ id: NIL_ID }` to represent an empty selection.

```js
import { NIL_ID, component, entityLookup, f32, read, singleton, system, u64 } from '@dark-star/ecs';

const Health = component({ points: f32 });
const SelectedUnit = singleton({ id: u64 });
const selectedHealth = entityLookup(read(Health));

const reportSelectedHealth = system([read(SelectedUnit), selectedHealth], (selection, lookup) => {
	if (selection.id === NIL_ID) {
		return;
	}

	const health = lookup.get(selection.id, Health);
	if (health) {
		console.log('Selected unit health:', health.points);
	}
});
```

`get()` returns `null` when the entity is gone or no longer has the component. Use `exists(id)` to check whether the entity is alive, or `has(id, Health)` to check for the component without retrieving its view. Use the saved ID with the world that issued it and keep the resolved view inside the callback. See [Keep a reference across systems](../../entities.md#keep-a-reference-across-systems).

## Write by ID

Declare `entityLookup(write(Health))` when a system will change the target's health. The scheduler accounts for that write alongside component access from queries and other lookups. A writable lookup can reach entities outside a job's own rows, so the executor keeps that [query system](../../systems.md#when-the-ecs-keeps-the-work-together) in one job.
