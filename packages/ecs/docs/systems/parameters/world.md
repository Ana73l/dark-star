# World

The `World` parameter gives a system the main world. Use it for operations that coordinate the world itself, such as applying pending commands between two systems. A system that receives `World` runs on the main thread.

## Commit between systems

If a projectile needs to move on the tick it is spawned, add a commit after the firing system and before the projectile update system. The [commands guide](../../commands.md#when-changes-become-visible) defines `fire` to queue the spawns and `advance` to query the projectiles.

```js
import { World, system } from '@dark-star/ecs';

const publishSpawns = system([World], async (world) => {
	await world.sync.commit();
})
	.after(fire)
	.before(advance);
```

The awaited commit makes queued spawns visible before `advance` runs, including commands recorded by workers. For changes that can wait for the usual tick commit, queue them through [EntityCommands](entity-commands.md).

## Choose the access the system needs

`World` exposes several services, so it declares broad access and can limit how much work the scheduler runs alongside the system. When a system only needs to read a component or update a shared value, use a query, entity lookup, or singleton to describe that access directly. See [World](../../world.md) for building and driving the simulation.
