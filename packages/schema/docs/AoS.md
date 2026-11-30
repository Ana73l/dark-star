# Array of structs

An array of structs keeps all the fields of each record together in a buffer. A **byte offset** tells the view where the record starts. Pass the offset of the record you want to read or write.

## Store waypoint records

Write a waypoint into the second record of a level buffer. Read the same bytes through a readonly view.

<!-- language-tabs -->

#### JavaScript

```js
import {
	createMutableSchemaViewClassAoS,
	createReadonlySchemaViewClassAoS,
	float32,
	sizeOf,
	string8,
	uint32
} from '@dark-star/schema';

const Waypoint = { id: uint32, east: float32, north: float32, label: string8(12) };
const WriteWaypoint = createMutableSchemaViewClassAoS(Waypoint);
const ReadWaypoint = createReadonlySchemaViewClassAoS(Waypoint);
const stride = sizeOf(Waypoint);
const buffer = new ArrayBuffer(2 * stride);
const data = new DataView(buffer);

const waypoint = new WriteWaypoint(data, stride);
waypoint.id = 102;
waypoint.east = 20;
waypoint.north = 16;
waypoint.label = 'Trail fork';

const saved = new ReadWaypoint(data, stride);
console.log(saved.id, saved.east, saved.north, saved.label); // 102 20 16 Trail fork
```

#### TypeScript

```ts
import {
	createMutableSchemaViewClassAoS,
	createReadonlySchemaViewClassAoS,
	float32,
	sizeOf,
	string8,
	uint32
} from '@dark-star/schema';
import type { DataFromSchema } from '@dark-star/schema';

const Waypoint = { id: uint32, east: float32, north: float32, label: string8(12) };
const WriteWaypoint = createMutableSchemaViewClassAoS(Waypoint);
const ReadWaypoint = createReadonlySchemaViewClassAoS(Waypoint);
const stride = sizeOf(Waypoint);
const buffer = new ArrayBuffer(2 * stride);
const data = new DataView(buffer);

const waypoint = new WriteWaypoint(data, stride);
waypoint.id = 102;
waypoint.east = 20;
waypoint.north = 16;
waypoint.label = 'Trail fork';

const saved: Readonly<DataFromSchema<typeof Waypoint>> = new ReadWaypoint(data, stride);
console.log(saved.id, saved.east, saved.north, saved.label); // 102 20 16 Trail fork
```

<!-- /language-tabs -->

## Open a view over existing records

| Factory                                    | Returns                                         |
| ------------------------------------------ | ----------------------------------------------- |
| `createMutableSchemaViewClassAoS(schema)`  | A view class with writable field properties.    |
| `createReadonlySchemaViewClassAoS(schema)` | A view class with getter-only field properties. |

- **Record offset.** Construct a view with `new View(dataView, offset)`. The offset defaults to `0` and is relative to the start of the supplied [`DataView`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/DataView).
- **Record stride.** Allocate `count * sizeOf(schema)` bytes and pass `index * sizeOf(schema)` as the byte offset for each record. The stride includes field and trailing padding.
- **Field order and byte order.** AoS fields follow schema property order. Built-in multi-byte fields use little-endian encoding. AoS `float16` fields require the 16-bit float methods on `DataView`.
- **Live data.** Views reflect changes made through other views of the same storage.

If a file has a header, start the `DataView` after that header. The first record is then at offset zero within the view. Use the file's field order to calculate how many bytes each record occupies. See [Layout and padding](AlignmentAndSize.md).
