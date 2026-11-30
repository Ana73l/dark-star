# Components

Components describe the data or membership stored on an entity. Define each component once and reuse it when registering, spawning, and reading.

[Entity storage](Docs.md)

## Choose a component kind

| Kind                        | Use                                                                    |
| --------------------------- | ---------------------------------------------------------------------- |
| `component(schema)`         | Stores data with one column per field (SoA).                           |
| `component(schema).asAoS()` | Stores each component value with its fields together (AoS).            |
| `tag()`                     | Represents membership, such as `Visible`, without stored field values. |
| `singleton(schema)`         | Stores one value on the singleton's own entity in each registry.       |
| `Entity`                    | Provides access to the built-in entity ID. Every entity has an ID.     |

Use a structure of arrays (SoA) to process the same field across many entities. Use an array of structs (AoS) to keep the fields for one entity together. Define the fields with [`@dark-star/schema`](../../schema/docs/Fields.md).

## Tag a visible entity

```js
import { Registry, tag } from '@dark-star/entities';

const Visible = tag();
const registry = new Registry();
registry.registerComponent(Visible);

const entityId = registry.createEntity([Visible]);
console.log(registry.hasComponent(entityId, Visible)); // true
```

Use `hasComponent()` for tag membership. `getComponent()` returns `null` for tags.

## Store a scene setting

Attach singleton data to the ID returned by `registerComponent()`. Reuse that ID to read or update the value.

```js
import { Registry, singleton } from '@dark-star/entities';
import { float32 } from '@dark-star/schema';

const SceneSettings = singleton({ unitsPerMeter: float32 });
const registry = new Registry();

const settingsId = registry.registerComponent(SceneSettings);
registry.attachComponent(settingsId, SceneSettings, { unitsPerMeter: 100 });

console.log(registry.getComponent(settingsId, SceneSettings)?.unitsPerMeter); // 100
```

## Describe values in TypeScript

| Type                                                                 | Use                                                                     |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `Component`                                                          | Accept a component in a helper that works across schemas.               |
| `SoAComponent`, `AoSComponent`, `TagComponent`, `SingletonComponent` | Accept a specific component kind in a helper.                           |
| `ComponentData<typeof Position>`                                     | Describe the fields available when reading a `Position` view.           |
| `ComponentWriteData<typeof Position>`                                | Describe a write payload. Data components accept partial field updates. |
| `ComponentId`                                                        | Identify a component registered with a registry.                        |

- **Variants.** Use `clone()`, `extend(schema)`, or a layout conversion to create a new component. Register the result before using it.
- **Identity.** Components created separately have separate identities, even when their fields match. Reuse the original component throughout the application.

See [`component()`](https://ana73l.github.io/dark-star/api/dark-star/entities/functions/component/), [`tag()`](https://ana73l.github.io/dark-star/api/dark-star/entities/functions/tag/), and [`singleton()`](https://ana73l.github.io/dark-star/api/dark-star/entities/functions/singleton/) in the API Reference.
