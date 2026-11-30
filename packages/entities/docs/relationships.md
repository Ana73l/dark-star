# Relationships

A relationship connects a source entity to a target. Attach the relation–target pair to the source using the registry.

[Entity storage](Docs.md)

## Link an entity to a parent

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

A route can store its distance on the pair between two locations.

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

- **Registration.** Register the relationship. Pass a target ID or registered component to create a pair.
- **Removal.** Detach a specific pair with `detachComponent(source, pair)`. Destroying a target removes incoming pairs. The former source entities remain live.

See [Relationship queries](queries.md#relationship-queries) for exact targets, wildcards, and traversal.

See [`relationship()`](https://ana73l.github.io/dark-star/api/dark-star/entities/functions/relationship/) and [`RelationshipQuery`](https://ana73l.github.io/dark-star/api/dark-star/entities/classes/relationshipquery/) in the API Reference.
