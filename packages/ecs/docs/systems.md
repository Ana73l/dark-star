# Systems

A **system** is a function that implements part of the application's behavior. The [world](world.md) runs its registered systems on each tick according to their scheduling rules. A system can use a [query](queries.md) to work on matching entities or receive inputs such as resources and event streams through parameters.

Systems declare what they read and write so the scheduler can identify work that can run together. For example, a movement system updates positions, and an impact system can run after it to check the new positions for collisions.

## System parameters

A **system parameter** tells the ECS which value to supply to a callback and how the system will use it. The scheduler can use that declaration to account for access and thread requirements. A scoreboard system can declare read access to `PointsAwarded` and write access to `Score`, then receive the stream and singleton in that order.

```js
import { event, read, singleton, system, u32, write } from '@dark-star/ecs';

const PointsAwarded = event({ amount: u32 });
const Score = singleton({ total: u32 });

const applyPoints = system([read(PointsAwarded), write(Score)], (awards, score) => {
	awards.each(({ amount }) => {
		score.total += amount;
	});
});
```

In a query system, the query result comes first, followed by the listed parameters. The same parameter lists work with [`onStartup()` and `world.execute()`](world.md#seed-a-world-and-run-one-off-work).

### What can be a parameter

Choose a parameter based on how the system finds its input. A healing system can query groups of entities, look up one target by ID, or read a rule shared by the whole world.

| Declaration | What the callback gets |
| --- | --- |
| A selector from `query().select()` or `Archetype.select()` | A result that can iterate matching entities. The selector declares access to the selected components. |
| `entityLookup(read(Health))` | A lookup for reading health by entity ID. Use `write(Health)` inside the lookup to edit it. |
| `read(Settings)` or `write(Settings)`, where `Settings` is a singleton | A view of the world's single settings value. |
| `read(Grid)` or `write(Grid)`, where `Grid` is a resource | The grid object. A [partition](resources.md#resource-partitions) can supply one region at a time. |
| `read(Damage)` or `write(Damage)`, where `Damage` is an event | The damage stream. Declare write access to emit or clear events. |
| A built-in or custom system parameter | The value that parameter supplies. |

For data stored on each entity, pass a selector or an entity lookup. For a value shared by the world, put it in a singleton or resource. A bare event or resource descriptor also works and declares write access. Use an empty list for a callback that needs no ECS data.

### Built-in parameters

Some systems need to act on the world itself, such as queuing a spawn or calling a dedicated worker. The built-in parameters give the scheduler enough information to place that work on the right thread.

| Parameter | Use |
| --- | --- |
| `EntityCommands` | Queue spawns, attachments, removals, and destruction. Available on main and in ECS workers. See [Commands](commands.md). |
| `World` | Access the main world, for example to [apply queued commands between systems](commands.md#when-changes-become-visible). The system runs on main. |
| A descriptor from `thread()` | Receive the handle for a dedicated worker registered with [`registerThread()`](world.md#configure-the-builder). The system that calls the worker's methods runs on main. |

A system must run on main if any of its parameters requires it. For example, wrapping a main-thread-only resource in `read()` still keeps the system on main.

### Custom parameters

A browser presentation system may need the viewport even though it is outside ECS storage. Implement [`MainParameter<T>`](https://ana73l.github.io/dark-star/api/dark-star/ecs/interfaces/mainparameter/) for a value available only on the main thread. Implement [`SharedParameter<T>`](https://ana73l.github.io/dark-star/api/dark-star/ecs/interfaces/sharedparameter/) when the value can be resolved on a worker as well.

| Member | What it does |
| --- | --- |
| `mainThreadOnly` | Set to `true` for main-thread work or `false` if workers can use the parameter. |
| `resolve(world)` | Return the value the callback receives. A shared parameter can use the services in `WorldContext`. A main parameter receives the main `World`. |
| `conflictsWith(other)` | Return `true` when the accesses cannot safely run together. |

A shared parameter resolves in the world for the thread running the system. To let several threads use the same bytes, use shared storage. For a browser-only input such as the viewport, use a main parameter.

<!-- language-tabs -->

#### JavaScript

```js
import { system } from '@dark-star/ecs';

const BrowserViewport = {
	mainThreadOnly: true,
	conflictsWith() {
		return false;
	},
	resolve() {
		return window;
	},
};

const reportViewport = system([BrowserViewport], (viewport) => {
	console.log(viewport.innerWidth, viewport.innerHeight);
});
```

#### TypeScript

```ts
import { system } from '@dark-star/ecs';
import type { MainParameter } from '@dark-star/ecs';

const BrowserViewport: MainParameter<Window> = {
	mainThreadOnly: true,
	conflictsWith() {
		return false;
	},
	resolve() {
		return window;
	},
};

const reportViewport = system([BrowserViewport], (viewport) => {
	console.log(viewport.innerWidth, viewport.innerHeight);
});
```

<!-- /language-tabs -->

Here the system only reads browser dimensions. The parameter supplies the window and declares that those reads do not conflict with other ECS access.

## Single-threaded systems

A simulation clock needs one counter update per tick. Use `system(parameters, callback)` to declare that work as one job, with a writable singleton to hold the count.

```js
import { singleton, system, u32, write } from '@dark-star/ecs';

const SimulationClock = singleton({ tick: u32 });
const advanceClock = system([write(SimulationClock)], (clock) => {
	clock.tick++;
});
```

An ordinary system runs as one job. With workers enabled, the job can run on main or a worker, depending on which thread can access its parameters. Use `system([], callback)` when the function needs no ECS data.

## Query systems

A cooling system can use one cooling rate to update every piece of equipment with `Heat`. Use `selector.system()` so the callback receives the matching data first, followed by parameters such as the shared cooling rate.

```js
import { component, f32, query, read, singleton, write } from '@dark-star/ecs';

const Heat = component({ degrees: f32 });
const Cooling = singleton({ degreesPerTick: f32 });

const coolEquipment = query()
	.with(Heat)
	.select(write(Heat))
	.system([read(Cooling)], (rows, cooling) => {
		for (const [count, heat] of rows) {
			for (let row = 0; row < count; row++) {
				heat.degrees[row] = Math.max(0, heat.degrees[row] - cooling.degreesPerTick);
			}
		}
	});
```

Call `selector.system(callback)` when the selector is the only input. Pass a selector to `system([selector, ...], callback)` when the same system needs several query results.

### Prefer raw iteration for large workloads

Cooling a large population of entities is a tight numeric loop. Prefer **raw iteration** because `for...of` yields batches and the inner loop can read and write SoA typed arrays directly. Reserve `.each()` for very small workloads, such as inspecting a few selected entities, because it invokes a callback and accesses a row view for each entity.

In a single-threaded Node.js movement benchmark with one million entities, the median tick took 2.5 ms with raw iteration and 49.5 ms with `.each()`. See [Queries](queries.md#iterate-batches) for the batch layout.

## Main-thread-only systems

A system that updates the browser's score label needs the thread that owns the page. Chain `forceOnMainThread()` on the system so the scheduler keeps it there even when all its parameters are available to workers.

```js
import { read, singleton, system, u32 } from '@dark-star/ecs';

const Score = singleton({ total: u32 });
const displayScore = system(
	[read(Score)],
	(score) => {
		const label = document.querySelector('#score');
		if (label) {
			label.textContent = String(score.total);
		}
	}
)
	.forceOnMainThread();
```

A system that asks for a main-thread parameter, such as a local renderer [resource](resources.md), stays on main automatically.

## Parallel query systems

Moving one entity only requires its own position and velocity. Chain `.parallel()` to let the ECS turn the query results into several jobs, each with its own group of entities to update.

```js
import { component, f32, query, read, write } from '@dark-star/ecs';

const Position = component({ x: f32 });
const Velocity = component({ x: f32 });

const move = query()
	.with(Position, Velocity)
	.select(write(Position), read(Velocity))
	.system((rows) => {
		for (const [count, position, velocity] of rows) {
			for (let row = 0; row < count; row++) {
				position.x[row] += velocity.x[row];
			}
		}
	})
	.parallel();
```

### When the ECS keeps the work together

Splitting a query works when each job can complete its updates without changing data another job needs. An input that breaks this isolation can keep the whole system in one job.

- **Shared settings.** Every job can read the same value, such as a speed limit. If the system writes to a singleton, such as a shared score, the ECS runs the whole system as one job.
- **Extra queries and lookups.** A writable extra query or entity lookup can reach entities assigned to other jobs. The ECS keeps that system in one job. An extra read can also prevent splitting if another job could write the data it reads.

### Parallel relationship queries

A query for a parent's direct children can be split across jobs. A primary query that follows several links, such as finding children and grandchildren in one search, runs as one job. The same applies when the primary query combines multiple relationship terms.

To process several independent parent entities, split the parents across jobs. Give the system a second, read-only selector to find each parent's descendants. Keep updates on the parent rows the job was given. See [Relationships](relationships.md#traverse-a-hierarchy) for a traversal example.

## Parallel resource systems

Old threats can fade independently in different sectors of a navigation map. A [resource partition](resources.md#resource-partitions) supplies one sector per invocation so a parallel system can update those cells alongside other sectors.

```js
import { system, write } from '@dark-star/ecs';
import { ThreatSectors } from './threat-map.mjs';

const fadeThreat = system(
	[write(ThreatSectors)],
	(sector) => {
		for (let cell = 0; cell < sector.length; cell++) {
			sector[cell] = Math.max(0, sector[cell] - 0.02);
		}
	}
)
	.parallel();
```

Use one partitioned resource per system so each job has a single region to update. The jobs can still read the same settings.

## Ordering

Use `applyHit.after(recharge)` to make a shield recharge before it absorbs a hit. You can express the same order with `recharge.before(applyHit)`. Both methods can take several systems.

```js
import { component, f32, query, write } from '@dark-star/ecs';

const Shield = component({ points: f32 });
const Health = component({ points: f32 });
const defended = query()
	.with(Shield, Health);

const recharge = defended
	.select(write(Shield))
	.system((rows) => {
		for (const [count, shield] of rows) {
			for (let row = 0; row < count; row++) {
				shield.points[row] = Math.min(shield.points[row] + 2, 10);
			}
		}
	});

const applyHit = defended
	.select(write(Shield), write(Health))
	.system((rows) => {
		for (const [count, shield, health] of rows) {
			for (let row = 0; row < count; row++) {
				const absorbed = Math.min(shield.points[row], 3);
				shield.points[row] -= absorbed;
				health.points[row] -= 3 - absorbed;
			}
		}
	})
	.after(recharge);
```

The ECS already keeps conflicting reads and writes apart. Ordering chooses which happens first. If the second system needs to see an entity spawned by the first system in the same tick, place a [command commit](commands.md#when-changes-become-visible) between them.

## Tick rate

Performance counters rarely need publishing on every simulation step. Use `rate(60)` to report them every 60 eligible ticks, independent of how much simulation time each tick represents.

```js
import { read, singleton, system, u32 } from '@dark-star/ecs';

const FrameStats = singleton({ visible: u32 });
const logStats = system(
	[read(FrameStats)],
	(stats) => {
		console.log('Visible entities:', stats.visible);
	}
)
	.rate(60);
```

## Elapsed-time intervals

Energy regeneration can run every half-second of simulation time even when individual ticks represent different durations. Set `interval(0.5)` and pass elapsed seconds to `world.tick(deltaTime)` so the scheduler can accumulate that time.

```js
import { f32, singleton, system, write } from '@dark-star/ecs';

const Energy = singleton({ value: f32 });
const regenerate = system(
	[write(Energy)],
	(energy) => {
		energy.value = Math.min(energy.value + 1, 100);
	}
)
	.interval(0.5);
```

Choose either elapsed time or tick rate for a system. The executor runs a due system at most once per tick. See [World](world.md) for ticking and system controls.

## Asynchronous systems

A system can refresh browser match status from an HTTP endpoint. Use an `async` callback when the scheduler needs to wait for an operation to finish before allowing dependent work to continue.

```js
import { singleton, system, u32, write } from '@dark-star/ecs';

const MatchStatus = singleton({ connectedPlayers: u32 });
const refreshStatus = system(
	[write(MatchStatus)],
	async (status) => {
		const response = await fetch('/match/status');
		if (response.ok) {
			const match = await response.json();
			status.connectedPlayers = match.connectedPlayers;
		}
	}
)
	.interval(5)
	.forceOnMainThread();
```

Waiting for a network reply inside a system can delay a tick. To keep the simulation running while the request is in flight, fetch in application code and pass the result back with [`world.execute()`](world.md#seed-a-world-and-run-one-off-work).

See [`system()`](https://ana73l.github.io/dark-star/api/dark-star/ecs/functions/system/) and [`QuerySystem`](https://ana73l.github.io/dark-star/api/dark-star/ecs/classes/querysystem/) in the API Reference.
