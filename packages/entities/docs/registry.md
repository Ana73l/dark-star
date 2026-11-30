# Registry

`Registry` owns entity IDs and component data. Use it to register components, create entities, and apply immediate changes.

[Entity storage](Docs.md)

## Add and update a position

Attach a position to an existing entity, then update one coordinate.

```js
import { Registry, component } from '@dark-star/entities';
import { float32 } from '@dark-star/schema';

const Position = component({ x: float32, y: float32 });
const registry = new Registry();
registry.registerComponent(Position);

const entityId = registry.createEntity();
registry.attachComponent(entityId, Position, { x: 12, y: 8 });
registry.setComponent(entityId, Position, { x: 18 });

const position = registry.getComponent(entityId, Position);
console.log(position?.x, position?.y); // 18 8
```

## Lifecycle and component access

| Operation                                   | Use                                                                                                                               |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `registerComponent(component)`              | Register a component. Repeated calls return the component's existing ID.                                                          |
| `createEntity()`                            | Create an empty entity. Pass a component list or an archetype to set its initial components.                                      |
| `exists(entity)`                            | Check whether the entity ID is live.                                                                                              |
| `hasComponent(entity, component)`           | Check membership for data, tags, or pairs.                                                                                        |
| `getComponent(entity, component)`           | Get a live view or `null` for a missing entity, missing component, or tag. Pass `true` as the third argument for readonly access. |
| `setComponent(entity, component, data)`     | Update fields on an existing component.                                                                                           |
| `attachComponent(entity, component, data?)` | Add a component or update it if present. Pass initial data for a data component.                                                  |
| `detachComponent(entity, component)`        | Remove a component while keeping the entity.                                                                                      |
| `destroyEntity(entity)`                     | Remove the entity and its components.                                                                                             |

- **Views.** A component view reads directly from the registry's storage. After adding or removing entities or components, look up the view again. Keep the entity ID for later lookups and copy any field values you want to save.
- **Identity.** Pass the component itself to preserve TypeScript field inference. Registry-issued component IDs are valid in that registry.
- **Initialization.** Bulk and single-entity initializers receive writable data views. The [archetype guide](archetypes.md) shows the callback order and lifetime.

See [`Registry`](https://ana73l.github.io/dark-star/api/dark-star/entities/classes/registry/) for the full method signatures.
