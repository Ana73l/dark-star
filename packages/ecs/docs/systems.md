# Systems

A **system** is a function that implements part of the application's behavior. A scheduled system can move projectiles every tick, while a [reactive system](systems/reactive.md) can assign each projectile an initial lifetime when it spawns. Register both with the [world](world.md) through `registerSystem()`.

Scheduled systems declare what they read and write so the scheduler can identify work that can run together. For example, a movement system updates positions, and an impact system can run after it to check the new positions for collisions.

## System parameters

A **system parameter** declares what the ECS passes to a system callback and how the system will use it. A scoreboard system can declare a read of point awards and a write to the score, then receive the event stream and the score view in that order. The scheduler uses those declarations to decide which systems can run together.

See [System parameters](systems/parameters.md) for the available inputs, access rules, and custom parameters.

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

Call `selector.system(callback)` when the selector is the only input.

### Use multiple queries in one system

A power grid system needs to know how much power generators supply and how much the machines draw. Give each group its own selector, then pass both selectors to `system()` so the callback can compare the totals.

```js
import { component, query, read, system, u32 } from '@dark-star/ecs';

const PowerOutput = component({ watts: u32 });
const PowerDemand = component({ watts: u32 });

const generators = query()
	.with(PowerOutput)
	.select(read(PowerOutput));
const machines = query()
	.with(PowerDemand)
	.select(read(PowerDemand));

const checkPowerBudget = system([generators, machines], (generatorBatches, machineBatches) => {
	let availableWatts = 0;
	for (const [count, output] of generatorBatches) {
		for (let row = 0; row < count; row++) {
			availableWatts += output.watts[row];
		}
	}

	let requiredWatts = 0;
	for (const [count, demand] of machineBatches) {
		for (let row = 0; row < count; row++) {
			requiredWatts += demand.watts[row];
		}
	}

	if (requiredWatts > availableWatts) {
		console.warn('Power shortfall (W):', requiredWatts - availableWatts);
	}
});
```

The callback receives a separate result for each selector in the order listed. When one query is the primary input, use `primary.system([otherSelector], callback)` to pass the extra selector. The primary result arrives first.

### Prefer raw iteration for large workloads

Cooling a large population of entities is a tight numeric loop. Prefer **raw iteration** because `for...of` yields batches and the inner loop can read and write SoA typed arrays directly. Reserve `.each()` for very small workloads, such as inspecting a few selected entities, because it invokes a callback and accesses a row view for each entity.

In a single-threaded Node.js movement benchmark with one million entities, the median tick took 2.5 ms with raw iteration and 49.5 ms with `.each()`. See [Queries](queries.md#iterate-batches) for the batch layout.

## Main-thread-only systems

A system that updates the browser's score label needs the thread that owns the page. Chain `forceOnMainThread()` on the system so the scheduler keeps it there even when all its parameters are available to workers.

```js
import { read, singleton, system, u32 } from '@dark-star/ecs';

const Score = singleton({ total: u32 });
const displayScore = system([read(Score)], (score) => {
	const label = document.querySelector('#score');
	if (label) {
		label.textContent = String(score.total);
	}
})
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
- **System state.** A writable [SystemState](systems/parameters/system-state.md) row is shared across the system's workers, so its updates stay together in one job. Each job can read the same readonly state. Use [SystemLocal](systems/parameters/system-local.md) for private scratch values that can be used independently on each thread.
- **Extra queries and lookups.** A writable extra query or entity lookup can reach entities assigned to other jobs. The ECS keeps that system in one job. An extra read can also prevent splitting if another job could write the data it reads.

### Parallel relationship queries

A query for a parent's direct children can be split across jobs. A primary query that follows several links, such as finding children and grandchildren in one search, runs as one job. The same applies when the primary query combines multiple relationship terms.

To process several independent parent entities, split the parents across jobs. Give the system a second, read-only selector to find each parent's descendants. Keep updates on the parent rows the job was given. See [Relationships](relationships.md#traverse-a-hierarchy) for a traversal example.

## Parallel resource systems

Old threats can fade independently in different sectors of a navigation map. A [resource partition](resources.md#resource-partitions) supplies one sector per invocation so a parallel system can update those cells alongside other sectors.

```js
import { system, write } from '@dark-star/ecs';
import { ThreatSectors } from './threat-map.mjs';

const fadeThreat = system([write(ThreatSectors)], (sector) => {
	for (let cell = 0; cell < sector.length; cell++) {
		sector[cell] = Math.max(0, sector[cell] - 0.02);
	}
})
	.parallel();
```

Use one partitioned resource per system so each job has a single region to update. The jobs can still read the same settings.

## Ordering

Use [phases](systems/phases.md) to order groups of systems when they access the same data. For example, an input system in `PreTick` can write the controls that a movement system reads in `Tick`. When two systems must run in a particular order even if their data is independent, declare the dependency directly.

Use `applyHit.after(recharge)` to make a shield recharge before it absorbs a hit. The equivalent declaration is `recharge.before(applyHit)`. Both methods accept several systems.

When ordering gameplay around a plugin system, put the declaration on the gameplay system so the shared system stays unchanged. Each system's `beforeSystems` and `afterSystems` sets contain only its own declarations. The scheduler combines them for the systems registered in the world.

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
const logStats = system([read(FrameStats)], (stats) => {
	console.log('Visible entities:', stats.visible);
})
	.rate(60);
```

## Elapsed-time intervals

Energy regeneration can run every half-second of simulation time even when individual ticks represent different durations. Set `interval(0.5)` and pass elapsed seconds to `world.tick(deltaTime)` so the scheduler can accumulate that time.

```js
import { f32, singleton, system, write } from '@dark-star/ecs';

const Energy = singleton({ value: f32 });
const regenerate = system([write(Energy)], (energy) => {
	energy.value = Math.min(energy.value + 1, 100);
})
	.interval(0.5);
```

Choose either elapsed time or tick rate for a system. The executor runs a due system at most once per tick. See [World](world.md) for ticking and system controls.

## Asynchronous systems

In a tower-defense game, placing a tower can block a route. A pathfinding worker can rebuild the flow field that tells agents which direction to move from each cell. The steering system needs the updated field on the same tick so agents steer around the new obstacle.

This example uses a [dedicated thread](systems/parameters/dedicated-threads.md) whose `buildFlowField()` method takes the blocked cells, grid width, and goal cell, then returns one direction per cell. The placement system marks the map dirty whenever it changes the blocked cells.

```js
import { resource, system, thread, write } from '@dark-star/ecs';
const PathWorker = thread(new URL('./navigation.worker.mjs', import.meta.url));
const width = 128;
const Routes = resource(() => ({
	blocked: new Uint8Array(width * width),
	goalCell: width * width - 1,
	directions: null,
	dirty: true
}));

const refreshPaths = system([PathWorker, write(Routes)], async (path, map) => {
	if (map.dirty) {
		map.directions = await path.api.buildFlowField(map.blocked, width, map.goalCell);
		map.dirty = false;
	}
});
```

Register `PathWorker`, `Routes`, and `refreshPaths` with the world builder. Use `.after()` to order the refresh after placement and `.before()` to order it before steering. The path calculation runs on the dedicated worker, and the scheduler waits for `refreshPaths` to store the result before the steering system reads `Routes`.

## System metadata

Chain `.meta()` after `system()` or `selector.system()` to label the descriptor for inspection. Use a package-qualified `name` for identification in code and diagnostics, a `displayName` for the label shown in tools, and a `description` to explain what the system does. Each field is optional.

```js
import { singleton, system, u32, write } from '@dark-star/ecs';

const SimulationClock = singleton({ tick: u32 });
const advanceClock = system([write(SimulationClock)], (clock) => {
	clock.tick++;
})
	.meta({
		name: '@example/game/advanceClock',
		displayName: 'Advance Simulation Clock',
		description: 'Increments the simulation clock counter each time the system runs.'
	});
```

Pass the descriptor itself to registration, ordering methods such as `.after()`, and [system controls](world.md#system-controls).
