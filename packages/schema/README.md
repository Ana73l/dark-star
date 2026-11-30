# @dark-star/schema

Read and write binary data as JavaScript properties with TypeScript types. Keep each record's fields together or give each field its own typed array.

## Installation

```sh
npm install @dark-star/schema
```

```sh
pnpm add @dark-star/schema
```

Requires a runtime with `Float16Array` support.

## Example

Write a waypoint directly into an `ArrayBuffer`.

```js
import { createMutableSchemaViewClassAoS, float32, sizeOf } from '@dark-star/schema';

const Waypoint = { east: float32, north: float32 };
const View = createMutableSchemaViewClassAoS(Waypoint);
const bytes = new DataView(new ArrayBuffer(sizeOf(Waypoint)));
const waypoint = new View(bytes);

waypoint.east = 20;
waypoint.north = 16;
console.log(waypoint.east, waypoint.north); // 20 16
```

## Documentation

- [Schema guide](https://ana73l.github.io/dark-star/guides/schema/)
- [API Reference](https://ana73l.github.io/dark-star/api/dark-star/schema/)
