# @dark-star/entities

High-performance archetype storage and query engine. Provides entity ids, component descriptors, registries, table/page storage, and query matching.

## Quick summary

- Archetype tables with fixed-size pages and columnar storage.
- AoS/SoA/Tag component descriptors plus built-in Entity component.
- Query registry that matches tables against component filters.
- Pair/relationship components for relation-target modeling.
- Deterministic entity ids with index + generation encoding.

## Installation

```bash
pnpm add @dark-star/entities
```
```bash
npm i @dark-star/entities
```

## Quickstart

```ts
import { Registry, component } from '@dark-star/entities';
import { f32 } from '@dark-star/schema';

const Position = component({ x: f32, y: f32 });
const Velocity = component({ x: f32, y: f32 });

const registry = new Registry();
registry.registerComponent(Position);
registry.registerComponent(Velocity);

const entity = registry.createEntity([Position, Velocity]);
registry.setComponent(entity, Position, { x: 1, y: 2 });
registry.setComponent(entity, Velocity, { x: 0.5, y: 0.0 });
```

## Core concepts

### Entity ids

Entity ids are 64-bit values with index + generation encoding. Use `createId`, `getIndex`, and `getGeneration` to inspect ids. `WILDCARD_ID` and `ANY_ID` are reserved for pair matching.

### Components

Components describe data layout and storage:

- `component(schema)` creates an SoA component.
- `AoSComponent` creates AoS storage.
- `TagComponent` represents data-less tags.
- `SingletonComponent` represents a component that can only be attached to itself.
- `relationship()` creates relation components that can be paired with targets.

### Registry

`Registry` owns entities, components, tables, and queries. It is the primary API for structural changes:

- `createEntity`, `destroyEntity`
- `attachComponent`, `detachComponent`, `setComponent`
- `registerComponent`

### Queries

Queries match tables by component filters and provide the matching tables. Use ECS for higher-level selection, but the entities package exposes `QueryRegistry` and `Query` for low-level usage.

## Examples

### Relationship components (pairs)

```ts
import { relationship, component, Registry } from '@dark-star/entities';
import { f32 } from '@dark-star/schema';

const Parent = relationship();
const Health = component({ value: f32 });

const registry = new Registry();
registry.registerComponent(Health);

const entity = registry.createEntity([Health]);
const pair = Parent(entity); // Pair component descriptor
registry.attachComponent(entity, pair);
```

### Singleton components

```ts
import { singleton, Registry } from '@dark-star/entities';
import { u32 } from '@dark-star/schema';

const Time = singleton({ tick: u32 });
const registry = new Registry();
const timeId = registry.registerComponent(Time);
registry.createEntity([timeId]);
```

## Architecture references

- Entities overview: `./docs/overview.md` (create if needed)
- ECS integration: `../ecs/docs/architecture.md`
- Schema fields: `../schema/README.md`

## API surface

Top-level exports include:

- `Registry`, `QueryRegistry`, `EntityRegistry`
- `component`, `relationship`, `singleton`
- `AoSComponent`, `SoAComponent`, `TagComponent`, `Entity`
- `createId`, `getIndex`, `getGeneration`, `createPair`
