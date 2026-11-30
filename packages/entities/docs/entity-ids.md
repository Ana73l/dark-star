# Entity IDs

The registry gives each entity a `bigint` ID. Keep it to find the same entity later. Call `registry.exists(id)` when the entity may have been destroyed.

[Entity storage](Docs.md)

## Check whether a selected entity still exists

```js
import { Registry } from '@dark-star/entities';

const registry = new Registry();
const selected = registry.createEntity();
console.log(registry.exists(selected)); // true

registry.destroyEntity(selected);
console.log(registry.exists(selected)); // false
```

## Compare and retain IDs

- **Comparison.** Compare the full ID with `===` and use it directly as a `Map` key or `Set` value.
- **Index and generation.** The index identifies a slot in storage. The generation helps tell an old entity apart from a new one in the same slot. Use `getIndex()` and `getGeneration()` for debugging, and clear stored IDs when entities are removed.
- **Registry scope.** Use an entity ID with the registry that issued it. A component ID identifies a registered component within that registry.
- **Serialization.** Encode IDs as decimal strings when serializing to JSON. Use a separate application identifier to track an object across independent registries or saved sessions.

## Reserved IDs

| Value                   | Meaning                                                |
| ----------------------- | ------------------------------------------------------ |
| `NIL_ID`                | Represents the absence of an ID.                       |
| `WILDCARD_ID`, `ANY_ID` | Stand in for a relation or target when matching pairs. |

See [Relationships](relationships.md) for examples of exact and wildcard targets.

See [`EntityId`](https://ana73l.github.io/dark-star/api/dark-star/entities/type-aliases/entityid/), [`getIndex()`](https://ana73l.github.io/dark-star/api/dark-star/entities/functions/getindex/), and [`getGeneration()`](https://ana73l.github.io/dark-star/api/dark-star/entities/functions/getgeneration/) in the API Reference.
