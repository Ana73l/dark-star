# Relationships

A scene hierarchy needs to say which entity is the parent of each child. A **relationship** connects a source entity to a target, and the registry stores that link as a pair. Attach `ChildOf(parentId)` to the child so queries can find children of that particular parent.

[Entity storage](Docs.md)

## Link an entity to a parent

Create the parent first so its live ID is available when attaching the pair to the child.

```js
import { Registry, relationship } from '@dark-star/entities';

const ChildOf = relationship();
const registry = new Registry();
registry.registerComponent(ChildOf);

const parentId = registry.createEntity();
const entityId = registry.createEntity();
registry.attachComponent(entityId, ChildOf(parentId));
```

## Store data on a link

A location can have several outgoing routes with different lengths. Store the distance on each pair so the destination determines which route value the registry reads.

```js
import { Registry, relationship } from '@dark-star/entities';
import { float32 } from '@dark-star/schema';

const RouteTo = relationship({ distance: float32 });
const registry = new Registry();
registry.registerComponent(RouteTo);

const sourceId = registry.createEntity();
const destinationId = registry.createEntity();
registry.attachComponent(sourceId, RouteTo(destinationId), { distance: 12.5 });

console.log(registry.getComponent(sourceId, RouteTo(destinationId))?.distance); // 12.5
```

## Match and remove links

When a source stops referring to a target, detach that exact pair. If the target is destroyed, the registry finds and removes its incoming links.

- **Registration.** Register the relationship. Pass a target ID or registered component to create a pair.
- **Removal.** Detach a specific pair with `detachComponent(source, pair)`. Destroying a target removes its incoming pairs while keeping the former source entities live.

See [Relationship queries](queries.md#relationship-queries) for exact targets, wildcards, and traversal.

See [`relationship()`](https://ana73l.github.io/dark-star/api/dark-star/entities/functions/relationship/) and [`QueryRegistry.registerQuery()`](https://ana73l.github.io/dark-star/api/dark-star/entities/classes/queryregistry/#registerquery) in the API Reference.
