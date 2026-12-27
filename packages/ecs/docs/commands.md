# Commands and structural changes

**Commands** queue changes to the entities in a [world](world.md). Spawning, destroying, and adding or removing components are **structural changes** because they change which entities exist or how the ECS groups them for queries. Systems queue these changes through `EntityCommands`, and the world applies them at a synchronization point called a **commit**.

For example, a system can queue an expired projectile for destruction as it iterates a query. The projectile remains visible until the commit. To update an existing field such as position, use a writable query or entity lookup.

## Choose a command

Use the operation that matches the change. Spawning establishes a new entity and its initial components, while attaching or detaching components preserves the identity of an existing entity.

| Operation | Use it to |
| --- | --- |
| `spawn()` | Queue an entity with no components. |
| `spawn(components, initialize?)` | Create one entity and optionally initialize its data in list order. |
| `spawn(prefab)` | Create a root and any related entities with their declared defaults. |
| `spawn(prefab, selection, initialize)` | Override selected values on the root or its related entities. |
| `spawn(count, ...)` | Repeat any of these component list or prefab calls, passing the index last to the initializer. |
| `attach(entityId, component, data?)` | Add a data component, tag, or relationship. |
| `detach(entityId, component)` | Remove a component while keeping the entity. |
| `destroy(entityId)` | Remove an entity and its components. |

## Initialized spawns

A burst can create three projectiles with the same [prefab](prefabs.md) and a different lifetime for each one. Pass a count and use the zero-based initializer index to set the lifetime for each queued spawn.

```js
import { EntityCommands, component, prefab, system, tag, u32 } from '@dark-star/ecs';

const Lifetime = component({ ticks: u32 });
const ProjectileTag = tag();
const Projectile = prefab()
	.with(Lifetime)
	.with(ProjectileTag);

const fire = system([EntityCommands], (commands) => {
	commands.spawn(3, Projectile, [Lifetime], (lifetime, index) => {
		lifetime.ticks = index + 1;
	});
});
```

The initializer runs synchronously on the calling thread. Prefab initializers receive writable views in selection order. For a component list, the views follow list order, skipping tags and `Entity`. Keep those views inside the initializer. If a later initializer throws during a batch, the rows that already finished remain queued.

## Use a temporary ID

When several commands build up a beacon before it exists in the world, use the temporary ID returned by `spawn()` to address it in the same command buffer. Bulk spawns return `void` because they queue several entities at once.

```js
import { EntityCommands, component, f32, system, tag } from '@dark-star/ecs';

const Position = component({ x: f32, y: f32 });
const Beacon = tag();

const placeBeacon = system([EntityCommands], (commands) => {
	const beacon = commands.spawn();
	commands.attach(beacon, Position, { x: 12, y: 8 });
	commands.attach(beacon, Beacon);
});
```

Query the entity after the commit to obtain its live ID. Use the live ID as a [relationship target](relationships.md#attach-and-remove-a-link).

## Attach or detach components

An actor with an expired freeze timer can rejoin the movement query once its `Frozen` tag is gone. Queue removal of both the tag and timer, so the change takes effect at the commit while the actor keeps its ID and its other components.

```js
import { Entity, EntityCommands, component, f32, query, read, tag } from '@dark-star/ecs';

const Frozen = tag();
const FreezeTimer = component({ seconds: f32 });

const thaw = query()
	.with(Frozen, FreezeTimer)
	.select(Entity, read(FreezeTimer))
	.system([EntityCommands], (rows, commands) => {
		for (const [count, ids, timer] of rows) {
			for (let row = 0; row < count; row++) {
				if (timer.seconds[row] <= 0) {
					commands.detach(ids[row], Frozen);
					commands.detach(ids[row], FreezeTimer);
				}
			}
		}
	});
```

For a data component, `attach(id, Component, data)` accepts initial fields. If the entity already has the component, it applies the supplied fields when the command commits.

## Destroy entities

A projectile's lifetime system can count down to zero and queue `destroy(id)` as soon as it expires. Select the ID and writable lifetime from the `Projectile` prefab defined in [Initialized spawns](#initialized-spawns).

```js
import { Entity, write } from '@dark-star/ecs';

const advance = Projectile
	.select(Entity, write(Lifetime))
	.system([EntityCommands], (rows, commands) => {
		for (const [count, ids, lifetime] of rows) {
			for (let row = 0; row < count; row++) {
				lifetime.ticks[row]--;
				if (lifetime.ticks[row] === 0) {
					commands.destroy(ids[row]);
				}
			}
		}
	});
```

After a commit, later queries omit the projectile and lookups with its old ID report it as missing.

## When changes become visible

When two systems run on the same tick, the second may need a new field value, a worker's event, or a newly spawned entity. Those effects become visible at different boundaries.

| Change | Visibility |
| --- | --- |
| Direct writes to existing component fields | Ordered systems can read the values after the writer finishes. |
| Structural commands | The built-in executors apply pending commands at the start and end of a tick. |
| Commands from [reactive systems](systems/reactive.md) | The next round applies them before the same commit returns. |
| Worker events and resource updates | Multithreaded worlds publish stage output before the next stage. |

Normally, a projectile spawned by `fire` appears in queries on the next tick. If `advance` needs to count that projectile's lifetime on the spawn tick, put an explicit commit between the two systems.

```js
import { World } from '@dark-star/ecs';

const publishSpawns = system([World], async (world) => {
	await world.sync.commit();
})
	.after(fire)
	.before(advance);
```

The explicit commit applies queued changes from all threads, so `advance` sees the new projectiles even when `fire` runs on a worker.

See [`EntityCommands`](https://ana73l.github.io/dark-star/api/dark-star/ecs/variables/entitycommands/) and [`EntityCommandBuffer`](https://ana73l.github.io/dark-star/api/dark-star/ecs/interfaces/entitycommandbuffer/) in the API Reference.
