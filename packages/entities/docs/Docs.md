# Entity storage

A map editor needs to create props, update their positions, and find which props should be visible. `@dark-star/entities` provides a **registry** that owns the IDs and component data and applies those edits immediately. The editor decides when to make changes and run queries.

## Install

Add the storage package alongside the schema package used to define component fields.

```sh
npm install @dark-star/entities @dark-star/schema
```

```sh
pnpm add @dark-star/entities @dark-star/schema
```

Use `@dark-star/schema` to define the fields of data components.

## Store and read component data

To place a prop, register its position component and pass that component to `createEntity()`. The initializer receives a writable view for setting the initial coordinates. Keep the returned ID so a later edit can look up the same entity.

```js
import { Registry, component } from '@dark-star/entities';
import { float32 } from '@dark-star/schema';

const Position = component({ x: float32, y: float32 });
const registry = new Registry();
registry.registerComponent(Position);

const entityId = registry.createEntity([Position], (position) => {
	position.x = 12;
	position.y = 8;
});

const position = registry.getComponent(entityId, Position);
console.log(position?.x, position?.y); // 12 8
```

Three concepts matter when working with the registry:

- **Identity.** An entity ID refers to one live entity in one registry. The ID stays the same when the entity gains or loses components.
- **Storage.** Entities with the same component set share an archetype table. A component view reads the live data for its row. Copy fields to keep a snapshot.
- **Queries.** A query matches component combinations or relationships. It supports checking a specific ID or iterating matching tables and entities.

## Explore the library

Choose the topic that matches the next operation, from defining a prop's components to finding it by ID or relationship.

| Topic | Covers |
| --- | --- |
| [Components](components.md) | Define fields, tags, and singleton data. |
| [Archetypes](archetypes.md) | Reuse a component set for individual and bulk creation. |
| [Registry](registry.md) | Change component membership and manage the lifetime of entities. |
| [Relationships](relationships.md) | Attach pairs, match targets, and store data on links. |
| [Queries](queries.md) | Filter entities by component or relationship presence. |
| [Entity IDs](entity-ids.md) | Retain IDs and check whether they still refer to live entities. |

See the [Entities API Reference](https://ana73l.github.io/dark-star/api/dark-star/entities/) for exported types and methods.

## Cleanup

When a scene closes, call `registry.dispose()` to release its stored entities, queries, and listeners. If the registry belongs to a single scope, `using` disposes it automatically at the end of that scope.
