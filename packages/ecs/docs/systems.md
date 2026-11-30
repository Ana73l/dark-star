# Systems

A system is a function that does one job, such as moving enemies or updating the score. Its parameters tell the ECS what the function reads and writes. The scheduler uses that information to decide which systems can run together.

## System parameters

A system parameter tells the ECS what to supply to the callback. For example, `read(PointsAwarded)` asks for the current world's event stream. `write(Score)` asks for its writable score. The callback receives the resolved values in the order they appear in the list.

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

This example applies a small number of score awards. The parameter list also lets the scheduler see that this system reads events and writes the score. In a system created from a query selector, the query result comes first, followed by the listed parameters. Use the same parameter list shape in [`onStartup()` and `world.execute()`](world.md#seed-a-world-and-run-one-off-work).

### What can be a parameter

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

| Parameter | Use |
| --- | --- |
| `EntityCommands` | Queue spawns, attachments, removals, and destruction. Available on main and in ECS workers. See [Commands](commands.md). |
| `World` | Access the main world, for example to [apply queued commands between systems](commands.md#when-changes-become-visible). The system runs on main. |
| A descriptor from `thread()` | Receive the handle for a dedicated worker registered with [`registerThread()`](world.md#configure-the-builder). The system that calls the worker's methods runs on main. |

A system must run on main if any of its parameters requires it. For example, wrapping a main-thread-only resource in `read()` still keeps the system on main.

### Custom parameters

Implement [`MainParameter<T>`](https://ana73l.github.io/dark-star/api/dark-star/ecs/interfaces/mainparameter/) for values available only on main. Implement [`SharedParameter<T>`](https://ana73l.github.io/dark-star/api/dark-star/ecs/interfaces/sharedparameter/) for values that can be supplied on an ECS worker as well.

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

Use `system(parameters, callback)` for work that uses singletons, events, or resources. The callback receives the arguments in the same order as the parameter list. This clock advances once per tick while its system is enabled and unpaused.

```js
import { singleton, system, u32, write } from '@dark-star/ecs';

const SimulationClock = singleton({ tick: u32 });
const advanceClock = system([write(SimulationClock)], (clock) => {
	clock.tick++;
});
```

An ordinary system runs as one job. With workers enabled, the job can run on main or a worker, depending on which thread can access its parameters. Use `system([], callback)` when the function needs no ECS data.

## Query systems

Use `selector.system()` to do work on matching entities. The callback receives the query results first. Any additional parameters come next. This system reads one shared cooling setting and applies it to the matching equipment.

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

Use a `for...of` loop over batches, as above. This is called **raw iteration**. For SoA components, the inner loop reads and writes the typed arrays directly. `.each()` calls a function for every entity and accesses fields through row views. Use it only for very small workloads, such as inspecting a few selected entities.

In a single-threaded Node.js movement benchmark with one million entities, the median tick took 2.5 ms with raw iteration and 49.5 ms with `.each()`. See [Queries](queries.md#iterate-batches) for the batch layout.

## Main-thread-only systems

Some work must run on main. For example, a browser worker cannot update the page's score label. Call `forceOnMainThread()` on the system to keep that work on the thread that owns the page.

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

Use `.parallel()` when groups of entities can be updated independently. The ECS splits the query results into jobs. In this example, each job moves only the entities it receives.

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

- **Shared settings.** Every job can read the same value, such as a speed limit. If the system writes to a singleton, such as a shared score, the ECS runs the whole system as one job.
- **Extra queries and lookups.** A writable extra query or entity lookup can reach entities assigned to other jobs. The ECS keeps that system in one job. An extra read can also prevent splitting if another job could write the data it reads.

### Parallel relationship queries

A query for a parent's direct children can be split across jobs. A primary query that follows several links, such as finding children and grandchildren in one search, runs as one job. The same applies when the primary query combines multiple relationship terms.

To process several independent parent entities, split the parents across jobs. Give the system a second, read-only selector to find each parent's descendants. Keep updates on the parent rows the job was given. See [Relationships](relationships.md#traverse-a-hierarchy) for a traversal example.

## Parallel resource systems

Use a [resource partition](resources.md#resource-partitions) when the work can be divided into independent regions. This system fades old threats in a navigation map. Each invocation updates the cell values in one sector of the shared map.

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

Use one partitioned resource per system. Each job updates its own region. Jobs can share read-only settings.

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

Use `rate(n)` to run on every nth eligible tick. For example, publish performance counters every 60 ticks.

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

Use `interval(seconds)` to run a system after a set amount of simulation time. Each tick adds the time passed to `world.tick(deltaTime)`. This system restores one energy point every half-second of simulation time.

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

Use an `async` callback when later work must wait for it to finish. This browser example fetches match status every five simulation seconds.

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
