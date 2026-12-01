# EntityCommands

`EntityCommands` gives a system the command buffer for queuing structural changes. Use commands to spawn or destroy entities, or to change which components they carry. The world applies the queued changes at a commit, so the callback can keep iterating its current batch while recording edits.

## Queue component changes

An ability becomes ready when its cooldown reaches zero. The query selects the entity IDs and cooldown values. The callback queues removal of `Cooldown` and attachment of `Ready` for each ability whose timer has finished.

```js
import { Entity, EntityCommands, component, f32, query, read, tag } from '@dark-star/ecs';

const Cooldown = component({ seconds: f32 });
const Ready = tag();

const finishCooldowns = query()
	.with(Cooldown)
	.select(Entity, read(Cooldown))
	.system([EntityCommands], (batches, commands) => {
		for (const [count, ids, cooldowns] of batches) {
			for (let row = 0; row < count; row++) {
				if (cooldowns.seconds[row] <= 0) {
					commands.detach(ids[row], Cooldown);
					commands.attach(ids[row], Ready);
				}
			}
		}
	});
```

Pass `EntityCommands` directly as a parameter. Main-thread systems and worker systems can both record commands, and the main world applies them. Pending commands are applied at the tick boundaries, so a later query sees the new component set once the commands have committed.

When a later system needs the new structure in the same tick, use the [World parameter](world.md#commit-between-systems) to commit between the systems.

The same buffer supplies `spawn()` and `destroy()`. Pass a count to `spawn()` to create several entities at once. See [Commands and structural changes](../../commands.md).
