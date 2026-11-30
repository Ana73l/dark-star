# Events and event streams

Events report something that happened, such as a hit or a completed movement. Keep the lasting outcome in a component or resource. Several systems can observe the same event stream. An event remains available until the stream is cleared.

## Define a payload

Define the fields that systems will send and read. Here each `Damage` event says who took damage and how much they took. The examples below use this same event.

```js
import { event, f32, u64 } from '@dark-star/ecs';

const Damage = event({ target: u64, amount: f32 });
```

Choose a payload with just the information readers need. Here the `target` field holds a `bigint` ID. The target's current health stays in its component.

## Emit events

Declare `write(Damage)` to emit an event. This system deals damage each tick to actors with a burning tag.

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

A producer can emit several events in one invocation. Unspecified fields start at their zero values. Set the fields that carry IDs or other required payload data explicitly.

## Read and apply events

Declare `read(Damage)` when a system consumes the values. This reader inspects each event and locates the target's writable health through `entityLookup()`. It handles a missing entity or missing health by checking the lookup result.

```js
import { component, entityLookup, read, system } from '@dark-star/ecs';

const Health = component({ points: f32 });
const targets = entityLookup(write(Health));

const applyDamage = system(
	[read(Damage), targets],
	(damage, lookup) => {
		damage.each(({ target, amount }) => {
			const health = lookup.get(target, Health);
			if (health) {
				health.points = Math.max(0, health.points - amount);
			}
		});
	}
)
	.after(emitBurnDamage);
```

Use `count` to check how many events are visible and `get(index)` to inspect one. A batch loop yields a count and columns for each event page. Copy fields when keeping data for later because pages are reused.

## Clear the stream and order its systems

Give one system responsibility for clearing a per-tick stream. Run it before producers, then order readers after the producers whose events they need.

```js
const clearDamage = system(
	[write(Damage)],
	(damage) => {
		damage.clear();
	}
)
	.before(emitBurnDamage);
```

The resulting order is `clearDamage`, `emitBurnDamage`, then `applyDamage`. Readers can inspect the same events before the next clear. This pattern avoids applying damage from the previous tick a second time.

## Capacity and multithreading

Set `event(schema, { pageCapacity })` when the default allocation of 1,024 events per page is unsuitable. A full page advances to the next retained page or allocates one. A page capacity of zero disables emission.

Each thread uses its own event pages. The ECS shares their new events before the next group of systems starts. Clear the stream before any system writes to it. Events from several workers can be read in a different order from the one in which they were sent.

See [`event()`](https://ana73l.github.io/dark-star/api/dark-star/ecs/functions/event/) and [`EventStreamWriter`](https://ana73l.github.io/dark-star/api/dark-star/ecs/interfaces/eventstreamwriter/) in the API Reference.
