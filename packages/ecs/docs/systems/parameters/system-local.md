# System local

`SystemLocal()` supplies a reusable value owned by a single registered system on one executing thread. Use it for scratch buffers, caches, and objects that a system needs between invocations. A synchronous factory creates the value when the ECS binds the system during world construction.

## Reuse a scratch buffer

A faction statistics system counts units by faction ID and writes the totals to faction entities. A local array holds the intermediate counts, with one entry for each possible 8-bit faction ID. The system clears and reuses the array on every invocation.

```js
import { SystemLocal, component, query, read, system, u8, u32, write } from '@dark-star/ecs';

const UnitFaction = component({ id: u8 });
const FactionTotals = component({ id: u8, units: u32 });

const units = query()
	.with(UnitFaction)
	.select(read(UnitFaction));
const factions = query()
	.with(FactionTotals)
	.select(write(FactionTotals));

const countUnits = system([units, factions, SystemLocal(() => new Uint32Array(256))], (units, factions, counts) => {
	counts.fill(0);

	for (const [count, faction] of units) {
		const ids = faction.id;
		for (let row = 0; row < count; row++) {
			counts[ids[row]]++;
		}
	}

	for (const [count, faction] of factions) {
		const { id, units } = faction;
		for (let row = 0; row < count; row++) {
			units[row] = counts[id[row]];
		}
	}
});
```

Pass `SystemLocal(factory)` directly in the system's parameter list. Register the system and its components as usual. The ECS creates and reuses a value for each slot, without separate resource registration.

## Use private scratch storage in a parallel system

The [spatial plugin](/dark-star/plugins/spatial/) provides reusable result buffers for queries. A system can allocate a buffer with capacity for its usual workload as a local parameter. In this example, a tower records the number of entities within its targeting radius using the buffer allocated for the system on the executing thread.

```ts
import { SystemLocal, component, f32, query, read, u32, write } from '@dark-star/ecs';
import { SpatialBatchResultBuffer, SpatialIndex3 } from '@dark-star/spatial';
import { Position3 } from '@dark-star/transforms3';

const TargetSearch = component({ radius: f32, mask: u32 });
const NearbyTargets = component({ count: u32 });

const countNearbyTargets = query()
	.with(Position3, TargetSearch, NearbyTargets)
	.select(read(Position3), read(TargetSearch), write(NearbyTargets))
	.system([read(SpatialIndex3), SystemLocal(() => new SpatialBatchResultBuffer(256, 4096))], (rows, spatial, batch) => {
		for (const [count, positions, searches, nearby] of rows) {
			const { x, y, z } = positions;
			const { radius, mask } = searches;
			const { offsets } = spatial.queryRadii(count, { x, y, z, radius }, mask, batch);
			const nearbyCount = nearby.count;

			for (let row = 0; row < count; row++) {
				nearbyCount[row] = offsets[row + 1] - offsets[row];
			}
		}
	})
	.parallel()
	.after(SpatialIndex3.rebuild);
```

The main executor and each worker eligible to execute the system create their own buffer. Every job on a thread reuses that thread's buffer, including subsequent ticks. Another system using the same local descriptor receives its own instance. A system restricted to the main thread creates its local values on main.

A system may run on different workers on different ticks. Use a [SystemState](system-state.md) parameter for persistent values that must follow the system across threads. Each world builds a new set of local values.

## Disposal

When the world is disposed, the ECS calls the synchronous `dispose()` method on local instances that provide one, or their `Symbol.dispose` method. It then releases the executor's references. For example, the spatial batch buffer above releases its retained capacity automatically. A local value can also be an ordinary object, typed array, or primitive without a disposal method.

SystemLocal parameters are available to registered systems, including query systems and resource-partition systems. Use a [resource](resources.md) for an object shared by multiple systems or passed to one-off world callbacks.
