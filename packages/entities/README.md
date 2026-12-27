# @dark-star/entities

Store entities and their typed component data in a registry. Create entities from reusable component sets, link them to each other, and find them with queries.

## Installation

```sh
npm install @dark-star/entities @dark-star/schema
```

```sh
pnpm add @dark-star/entities @dark-star/schema
```

## Example

Create an entity with a position and read its coordinates.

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

## Relationship ownership

By default, destroying a target removes the links to it and keeps the source entities alive. Use `.destroyWithTarget()` for parts that should disappear with their owner.

```js
import { Registry, relationship } from '@dark-star/entities';

const PartOf = relationship()
	.exclusive()
	.acyclic()
	.destroyWithTarget();

const registry = new Registry();
registry.registerComponent(PartOf);

const tower = registry.createEntity();
const turret = registry.createEntity([PartOf(tower)]);
const barrel = registry.createEntity([PartOf(turret)]);

registry.destroyEntity(tower);
console.log(registry.exists(turret), registry.exists(barrel)); // false false
```

## Documentation

- [Prefabs](https://ana73l.github.io/dark-star/guides/entities/prefabs/)
- [Entity storage guide](https://ana73l.github.io/dark-star/guides/entities/)
- [Relationships](https://ana73l.github.io/dark-star/guides/entities/relationships/)
- [API Reference](https://ana73l.github.io/dark-star/api/dark-star/entities/)
