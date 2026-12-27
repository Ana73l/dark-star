# Phases

A **phase** groups systems that belong to the same part of a world's lifetime. For example, a match can load the player's score at startup, update it during play, and save it when the world closes.

Pass the phase as the second argument to `registerSystem()`. Omitting it puts the system in `Tick`, so existing gameplay systems can take part without any changes.

| Phase | When it runs |
| --- | --- |
| `Startup` | Once during `build()`, after resources initialize and before workers receive the initial world state. |
| `PreTick` | Each tick, before conflicting work in `Tick` and `PostTick`. |
| `Tick` | Each tick, between conflicting work in `PreTick` and `PostTick`. |
| `PostTick` | Each tick, after conflicting work in `PreTick` and `Tick`, before the end-of-tick commit. |
| `Dispose` | Once during `world.dispose()`, after pending work finishes and before resources are released. |

## Order work within a tick

Suppose a game awards points for surviving a round. A timer advances in `PreTick`, the scoring system reads that timer in `Tick`, and the scoreboard reads the result in `PostTick`. The scheduler can infer the order from the three systems' declared access, even if a plugin registers the scoreboard first.

```js
import { PostTick, PreTick, createWorld, read, singleton, system, u32, write } from '@dark-star/ecs';

const Round = singleton({ ticks: u32 });
const Score = singleton({ points: u32 });

const advanceRound = system([write(Round)], (round) => {
	round.ticks++;
});

const awardPoints = system([read(Round), write(Score)], (round, score) => {
	if (round.ticks % 60 === 0) {
		score.points += 10;
	}
});

const displayScore = system([read(Score)], (score) => {
	console.log(score.points);
});

const world = await createWorld()
	.registerComponent(Round, { ticks: 59 })
	.registerComponent(Score, { points: 0 })
	.registerSystem(displayScore, PostTick)
	.registerSystem(awardPoints)
	.registerSystem(advanceRound, PreTick)
	.build();

await world.tick(); // Prints 10.
await world.dispose();
```

### When systems can overlap

All three tick phases share one schedule. A write conflicts with another read or write of the same data, while two readers can run together. An unrelated sound system in `PostTick` could therefore start alongside `advanceRound` in a world with workers.

The scheduler groups compatible systems into execution stages. Each stage finishes before the next one starts, so independent work can overlap across phase boundaries when it fits in the same stage. The worker executor can also run queries together when it knows they match disjoint tables. If a new archetype makes those queries overlap, it checks their access again and applies the phase order.

For dependencies the scheduler cannot see, such as two systems writing to the same external device, use [`system.after()` or `system.before()`](../systems.md#ordering). These dependencies apply even when the systems have no conflicting parameters.

### When changes become visible

Writing a score updates the existing singleton, so the scoreboard can read the new value during the same tick. Spawning an entity queues a [command](../commands.md). A spawn queued in `PreTick` normally reaches queries on the next tick, even if those queries run in `PostTick`.

To make a structural change visible sooner, order a system that awaits `world.sync.commit()` between the producer and consumer. [Reactive systems](reactive.md) run when matching changes commit and take no phase argument.

## Define nested phases

A combat plugin can group its systems under `Combat` and arrange for damage to resolve after shields recharge. A child created with `phase(parent)` inherits its parent's ordering relative to other groups. Calling `phase()` creates a child of `Tick`.

```js
import { createWorld, phase, singleton, system, u32, write } from '@dark-star/ecs';

const Combat = phase()
	.meta({ name: 'Combat' });
const Recharge = phase(Combat);
const Damage = phase(Combat)
	.after(Recharge);

const Shield = singleton({ points: u32 });
const recharge = system([write(Shield)], (shield) => {
	shield.points += 2;
});

const absorbHit = system([write(Shield)], (shield) => {
	shield.points = Math.max(0, shield.points - 3);
});

const world = await createWorld()
	.registerComponent(Shield, { points: 0 })
	.registerSystem(absorbHit, Damage)
	.registerSystem(recharge, Recharge)
	.build();

await world.tick(); // The shield recharges to 2, then absorbs the hit and drops to 0.
await world.dispose();
```

Siblings have no implied order. Either `Damage.after(Recharge)` or `Recharge.before(Damage)` gives conflicting recharge systems precedence. The same rule applies to their descendants, and ordering carries through intermediate groups even when they contain no systems.

The builder discovers phases through registered systems, their parents, and their ordering links. Configure custom phases before building the world. The scheduler caches these relationships, and each world keeps its own system assignments. Repeating a registration in the same phase has no effect, while assigning the same system to two phases in one builder is an error.

Keep ordering links within the same schedule. For example, a child of `Startup` can depend on another startup group. The world rejects cycles, including a child ordered after its own parent.

## Run setup and cleanup once

A browser game can restore a score from local storage before the first tick and save it during shutdown. Both systems run on the main thread, and the world awaits each one before continuing.

```js
import { Dispose, Startup, createWorld, read, singleton, system, u32, write } from '@dark-star/ecs';

const Score = singleton({ points: u32 });
const restoreScore = system([write(Score)], (score) => {
	score.points = Number(localStorage.getItem('points') ?? 0);
});

const saveScore = system([read(Score)], (score) => {
	localStorage.setItem('points', String(score.points));
});

const world = await createWorld()
	.registerComponent(Score, { points: 0 })
	.registerSystem(restoreScore, Startup)
	.registerSystem(saveScore, Dispose)
	.build();

await world.tick();
await world.dispose();
```

Startup systems run one at a time. The world applies each system's commands before the next one runs, so a second system can query entities created by the first. Declare a direct dependency when one startup system needs another's results.

During [cleanup](../world.md#cleanup), disposal systems can still read the final world state. Reactive systems have already stopped, and there is no final tick to process queued gameplay commands. Tick rates, intervals, and pause controls apply only to recurring systems.
