# Entities Docs

## Summary

Documentation index for `@dark-star/entities`.

## API usage

```ts
import { Registry, component } from '@dark-star/entities';
import { f32 } from '@dark-star/schema';

const Position = component({ x: f32, y: f32 });
const registry = new Registry();
registry.registerComponent(Position);
```

```js
import { Registry, component } from '@dark-star/entities';
import { f32 } from '@dark-star/schema';

const Position = component({ x: f32, y: f32 });
const registry = new Registry();
registry.registerComponent(Position);
```

## Architecture

See the README for an overview of tables, archetypes, and queries.

## Gotchas / Performance

- Prefer the `@dark-star/schema` docs for field-level layout and view details.

## Related links

### Getting Started

- [README](../README.md)

### Manuals

- [Storage and registries](../README.md)

### Cross-package

- [Schema README](../../schema/README.md)
- [Schema Docs](../../schema/docs/Docs.md)
- [ECS README](../../ecs/README.md)
