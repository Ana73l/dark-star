# Commands and structural changes

Use `EntityCommands` to queue actions such as spawning an enemy, removing a tag, or destroying a projectile. The ECS applies queued actions together during a **commit**. For an update to existing fields, such as moving an enemy, use a writable query or lookup.

## Choose a command

| Operation | Use it to |
| --- | --- |
| `spawn()` | Queue an entity with no components. |
| `spawn(shape, initialize?)` | Create one entity from a component list or archetype. |
| `spawn(count, shape, initialize?)` | Create many entities with the same shape. |
| `attach(entityId, component, data?)` | Add a data component, tag, or relationship. |
| `detach(entityId, component)` | Remove a component while keeping the entity. |
| `destroy(entityId)` | Remove an entity and its components. |

## Initialized spawns

Reuse an [archetype](archetypes.md) for repeated spawns. This firing system creates three projectiles and uses the initializer index to stagger their starting lifetimes.

```js
import { EntityCommands, archetype, component, system, tag, u32 } from '@dark-star/ecs';

const Lifetime = component({ ticks: u32 });
const ProjectileTag = tag();
const Projectile = archetype(Lifetime, ProjectileTag);

const fire = system([EntityCommands], (commands) => {
	commands.spawn(3, Projectile, (lifetime, index) => {
		lifetime.ticks = index + 1;
	});
});
```

Initializers run synchronously on the calling thread. Writable views follow the order of the data components. Tags and `Entity` are skipped. Keep the views within the initializer. Completed rows stay queued if a later initializer throws.

## Use a temporary ID

A single spawn returns a temporary ID for further commands in the same buffer. A bulk spawn returns `void`. This example queues a beacon entity and gives it a position and a tag before the command is applied.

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

Queue a tag to change whether a query includes an entity. This thawing system selects frozen actors whose timers have expired and queues removal of the tag. Their other components and IDs stay intact.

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

Queue `destroy(id)` to end an entity's lifetime. The lifetime system below uses the `Projectile` and `Lifetime` declarations from [Initialized spawns](#initialized-spawns).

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

| Change | Visibility |
| --- | --- |
| Direct writes to existing component fields | Ordered systems can read the values after the writer finishes. |
| Structural commands | The built-in executors apply pending commands at the start and end of a tick. |
| Worker events and resource updates | Multithreaded worlds publish stage output before the next stage. |

Use an explicit commit when a later system must see queued structural changes on the same tick. With the `fire` and `advance` systems above, this commit makes new projectiles visible to their lifetime system immediately.

```js
import { World } from '@dark-star/ecs';

const publishSpawns = system(
	[World],
	async (world) => {
		await world.sync.commit();
	}
)
	.after(fire)
	.before(advance);
```

`after()` and `before()` place the commit between spawning and advancing the projectiles. The commit applies queued changes from all threads. Use the normal end-of-tick commit when the next tick can see the changes.

See [`EntityCommands`](https://ana73l.github.io/dark-star/api/dark-star/ecs/variables/entitycommands/) and [`EntityCommandBuffer`](https://ana73l.github.io/dark-star/api/dark-star/ecs/interfaces/entitycommandbuffer/) in the API Reference.
