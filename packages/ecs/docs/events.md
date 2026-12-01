# Events and event streams

An **event** is a record of something that happened in a [world](world.md). Events let one system report an occurrence and other systems act on it when they run. The world keeps a stream for each registered event type, and records remain available until the stream is cleared.

For example, a projectile hit can trigger a health update, a sound, and a visual effect. The hit event reports what happened, while a [component](components.md) holds the target's remaining health for later ticks.

## Define a payload

Damage readers need to know which entity was hit and how much damage to apply. Define those fields in the schema passed to `event()` so every reader gets the same payload shape.

```js
import { event, f32, u64 } from '@dark-star/ecs';

const Damage = event({ target: u64, amount: f32 });
```

Choose a payload with just the information readers need. Here the `target` field holds a `bigint` ID. The target's current health stays in its component.

## Emit events

Burning actors take damage every tick. The producer asks for `write(Damage)` so it can emit one event per matching actor, and its query selects the IDs to put in those events.

```js
import { Entity, query, tag, write } from '@dark-star/ecs';

const Burning = tag();
const emitBurnDamage = query()
	.with(Burning)
	.select(Entity)
	.system([write(Damage)], (rows, damage) => {
		for (const [count, ids] of rows) {
			for (let row = 0; row < count; row++) {
				damage.emit({ target: ids[row], amount: 2 });
			}
		}
	});
```

A producer can emit several events in one invocation. Unspecified fields start at their zero values, so supply IDs and other required payload fields explicitly.

## Read and apply events

The damage system reads each hit and uses its target ID to find writable health. Declare `read(Damage)` for the stream and `entityLookup(write(Health))` for that lookup. A target may be gone or no longer have `Health`, so check the lookup result before applying damage.

```js
import { component, entityLookup, f32, read, system, write } from '@dark-star/ecs';

const Health = component({ points: f32 });
const targets = entityLookup(write(Health));

const applyDamage = system([read(Damage), targets], (damage, lookup) => {
	for (const [count, { target, amount }] of damage) {
		for (let row = 0; row < count; row++) {
			const health = lookup.get(BigInt(target[row]), Health);
			if (health) {
				health.points = Math.max(0, health.points - Number(amount[row]));
			}
		}
	}
})
	.after(emitBurnDamage);
```

Use `count` to check how many events are visible and `get(index)` to inspect one. A batch loop yields a count and columns for each event page. Copy fields when keeping data for later because pages are reused.

## Clear the stream and order its systems

If damage should apply once per tick, clear the previous tick's stream before emitting anything new. Give one system responsibility for that clear and order each reader after the producers whose events it needs.

```js
const clearDamage = system([write(Damage)], (damage) => {
	damage.clear();
})
	.before(emitBurnDamage);
```

The resulting order is `clearDamage`, `emitBurnDamage`, then `applyDamage`. Readers can inspect the same events before the next clear. This pattern avoids applying damage from the previous tick a second time.

## Capacity and multithreading

A large battle can emit more damage events than fit on the first page. The stream advances to a retained page or allocates another when it fills up. Set `event(schema, { pageCapacity })` to change the default of 1,024 events per page. A capacity of zero disables emission.

Each thread uses its own event pages. The ECS shares their new events before the next group of systems starts. Clear the stream before any system writes to it. Events from several workers can be read in a different order from the one in which they were sent.

See [`event()`](https://ana73l.github.io/dark-star/api/dark-star/ecs/functions/event/) and [`EventStreamWriter`](https://ana73l.github.io/dark-star/api/dark-star/ecs/interfaces/eventstreamwriter/) in the API Reference.
