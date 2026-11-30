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

## Documentation

- [Entity storage guide](https://ana73l.github.io/dark-star/guides/entities/)
- [API Reference](https://ana73l.github.io/dark-star/api/dark-star/entities/)
