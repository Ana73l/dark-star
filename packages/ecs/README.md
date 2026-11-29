# @dark-star/ecs

Fast, data-oriented Entity-Component-System (ECS) runtime for real-time simulations and games for node/deno/browser/electron. Built on archetype storage, typed queries, and worker-aware scheduling.

Quick summary:

- Archetype storage and query caching from @dark-star/entities.
- System scheduling with ordering, cadence, and parallel execution.
- Access-aware read/write conflicts to keep parallel work safe.
- Worker integration with shared memory for large workloads.
- Command buffers and event streams for deterministic changes.

## Installation

```bash
pnpm add @dark-star/ecs
```
```bash
npm i @dark-star/ecs
```

## Quickstart

```ts
import { createWorld, component, system, query, read, write, f32 } from '@dark-star/ecs';

const Position = component({ x: f32, y: f32 });
const Velocity = component({ x: f32, y: f32 });

const moveSystem = query()
    .with(Position, Velocity)
    .select(write(Position), read(Velocity))
    .system((result) => {
        result.each((pos, vel) => {
            pos.x += vel.x;
            pos.y += vel.y;
        });
    });

const world = await createWorld()
    .registerComponent(Position)
    .registerComponent(Velocity)
    .registerSystem(moveSystem)
    .build();

const entity = world.registry.createEntity([Position, Velocity]);
const pos = world.registry.getComponent(entity, Position)!;
const vel = world.registry.getComponent(entity, Velocity)!;
pos.x = 0;
pos.y = 0;
vel.x = 1;
vel.y = 0;

await world.tick(1 / 60);
await world.dispose();
```

## Docs

- Overview: `./docs/overview.md`
- Architecture: `./docs/architecture.md`
- Worlds and builders: `./docs/world.md`
- Systems and scheduling: `./docs/systems.md`
- Queries and access: `./docs/queries.md`
- Commands and structural changes: `./docs/commands.md`
- Events and event streams: `./docs/events.md`
- Threading and workers: `./docs/threading.md`

## Related packages

- Entities storage: `../entities/AGENTS.md`
- Schema and field types: `../schema/README.md`
- Threads and pool API: `../threads/README.md`
- Thread pool design notes: `../threads/docs/design-notes.md`
- Web worker runtime: `../web-worker/README.md`
- Misc utilities: `../misc/README.md`
