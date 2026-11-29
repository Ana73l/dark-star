# ECS Docs

## Summary

Documentation index for `@dark-star/ecs`.

## API usage

```ts
import { MainWorld } from '@dark-star/ecs';
import { component } from '@dark-star/entities';
import { f32 } from '@dark-star/schema';

const Position = component({ x: f32, y: f32 });
const world = await MainWorld.create({ components: [Position] });
await world.dispose();
```

```js
import { MainWorld } from '@dark-star/ecs';
import { component } from '@dark-star/entities';
import { f32 } from '@dark-star/schema';

const Position = component({ x: f32, y: f32 });
const world = await MainWorld.create({ components: [Position] });
await world.dispose();
```

## Architecture

The ECS layer builds on entities and schema to provide systems and scheduling.

## Gotchas / Performance

- Parallel execution depends on worker availability and shared memory support.

## Related links

### Getting Started

- [README](../README.md)

### Manuals

- [Overview](overview.md)
- [World](world.md)
- [Systems](systems.md)
- [Queries](queries.md)
- [Commands](commands.md)
- [Events](events.md)
- [Threading](threading.md)
- [Architecture](architecture.md)

### Cross-package

- [Entities README](../../entities/README.md)
- [Entities Docs](../../entities/docs/Docs.md)
- [Schema README](../../schema/README.md)
