# @dark-star/schema

`@dark-star/schema` defines binary records and creates views over existing buffers.

- **One schema, two layouts.** Store complete records together in an array of structs (AoS) or store each field in its own typed-array column in a structure of arrays (SoA).
- **Typed field access.** Read and write numbers, bigints, booleans, and fixed-width text as properties with inferred TypeScript types.
- **Caller-owned storage.** Open views over an `ArrayBuffer` or `SharedArrayBuffer` without copying the backing buffer.

## Table of contents

- [Installation](#installation)
- [Examples](#examples)
    - [Pack waypoint records](#pack-waypoint-records)
    - [Update a telemetry sample](#update-a-telemetry-sample)
    - [Reduce record padding](#reduce-record-padding)
- [API](#api)
    - [Schemas and fields](#schemas-and-fields)
    - [Array-of-structs views](#array-of-structs-views)
    - [Structure-of-arrays views](#structure-of-arrays-views)
    - [Layout helpers](#layout-helpers)

## Installation

```sh
npm install @dark-star/schema
```

```sh
pnpm add @dark-star/schema
```

The package requires a runtime with [`Float16Array`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Float16Array) support.

## Examples

### Pack waypoint records

Write a waypoint into the second record of a level buffer. Read the same bytes through a readonly view.

<details open>
<summary>JavaScript</summary>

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

</details>

<details>
<summary>TypeScript</summary>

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

</details>

### Update a telemetry sample

Correct a voltage reading and set its alarm through a record view. The updated values appear in the backing columns.

<details open>
<summary>JavaScript</summary>

```js
import { bool, createMutableSchemaViewClassSoA, float32, uint32 } from '@dark-star/schema';

const Reading = { tick: uint32, voltage: float32, alarm: bool };
const ReadingView = createMutableSchemaViewClassSoA(Reading);
const columns = {
	tick: new Uint32Array([100, 101, 102]),
	voltage: new Float32Array([3.25, 3.5, 3.5]),
	alarm: new Uint8Array(3)
};

const reading = new ReadingView(columns, 1);
reading.voltage += 0.25;
reading.alarm = reading.voltage > 3.5;

console.log(reading.tick, reading.voltage, reading.alarm); // 101 3.75 true
console.log(columns.voltage[1], columns.alarm[1]); // 3.75 1
```

</details>

<details>
<summary>TypeScript</summary>

```ts
import { bool, createMutableSchemaViewClassSoA, float32, uint32 } from '@dark-star/schema';
import type { SoAContainer } from '@dark-star/schema';

const Reading = { tick: uint32, voltage: float32, alarm: bool };
const ReadingView = createMutableSchemaViewClassSoA(Reading);
const columns = {
	tick: new Uint32Array([100, 101, 102]),
	voltage: new Float32Array([3.25, 3.5, 3.5]),
	alarm: new Uint8Array(3)
} satisfies SoAContainer<typeof Reading>;

const reading = new ReadingView(columns, 1);
reading.voltage += 0.25;
reading.alarm = reading.voltage > 3.5;

console.log(reading.tick, reading.voltage, reading.alarm); // 101 3.75 true
console.log(columns.voltage[1], columns.alarm[1]); // 3.75 1
```

</details>

### Reduce record padding

Normalize the field order when defining a new binary format. Keep the existing field order when reading or writing an established format.

```js
import { float32, normalizeSchema, sizeOf, uint8 } from '@dark-star/schema';

const SensorRecord = { channel: uint8, value: float32, flags: uint8 };
const PackedSensorRecord = normalizeSchema(SensorRecord);

console.log(sizeOf(SensorRecord), sizeOf(PackedSensorRecord)); // 12 8
```

## API

### Schemas and fields

- **Schema definition.** Map property names to field definitions. Import fields individually or through the `fields` namespace.
- **Value types.** `Field<T>` describes a field whose value is `T`. Use `DataFromSchema<S>` for the TypeScript shape of a record.
- **Storage.** A field's `bytes` and `alignment` describe its AoS layout. `typedArray` identifies its SoA storage class.
- **Field check.** `isField(value)` checks whether a value has the shape of a field definition.

| Field                 | Aliases                  | Value type | Bytes per field | SoA storage      |
| --------------------- | ------------------------ | ---------- | --------------- | ---------------- |
| `int8`                | `i8`                     | `number`   | 1               | `Int8Array`      |
| `uint8`               | `u8`                     | `number`   | 1               | `Uint8Array`     |
| `int16`               | `i16`, `short`           | `number`   | 2               | `Int16Array`     |
| `uint16`              | `u16`, `ushort`          | `number`   | 2               | `Uint16Array`    |
| `int32`               | `i32`, `int`             | `number`   | 4               | `Int32Array`     |
| `uint32`              | `u32`, `uint`            | `number`   | 4               | `Uint32Array`    |
| `int64`               | `i64`, `long`            | `bigint`   | 8               | `BigInt64Array`  |
| `uint64`              | `u64`, `ulong`           | `bigint`   | 8               | `BigUint64Array` |
| `float16`             | `f16`, `half`            | `number`   | 2               | `Float16Array`   |
| `float32`             | `f32`, `float`, `number` | `number`   | 4               | `Float32Array`   |
| `float64`             | `f64`, `double`          | `number`   | 8               | `Float64Array`   |
| `boolean`             | `bool`                   | `boolean`  | 1               | `Uint8Array`     |
| `char8`               |                          | `string`   | 1               | `Uint8Array`     |
| `char16`              |                          | `string`   | 2               | `Uint16Array`    |
| `string8(maxLength)`  |                          | `string`   | `maxLength`     | `Uint8Array`     |
| `string16(maxLength)` |                          | `string`   | `2 * maxLength` | `Uint16Array`    |

- **Booleans.** Views write `false` as `0` and `true` as `1`. Reads treat nonzero bytes as true.
- **Characters.** `char8` and `char16` store the first UTF-16 code unit. The 8-bit fields retain the low byte of each code unit.
- **Fixed-width strings.** `maxLength` is measured in code units. Writes truncate longer strings and zero-fill unused slots. Reads stop at the first zero code unit or the end of the field.

### Array-of-structs views

| Factory                                    | Returns                                         |
| ------------------------------------------ | ----------------------------------------------- |
| `createMutableSchemaViewClassAoS(schema)`  | A view class with writable field properties.    |
| `createReadonlySchemaViewClassAoS(schema)` | A view class with getter-only field properties. |

- **Record offset.** Construct a view with `new View(dataView, offset)`. The offset defaults to `0` and is relative to the start of the supplied [`DataView`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/DataView).
- **Record stride.** Allocate `count * sizeOf(schema)` bytes and pass `index * sizeOf(schema)` as the byte offset for each record. The stride includes field and trailing padding.
- **Field order and byte order.** AoS fields follow schema property order. Built-in multi-byte fields use little-endian encoding. AoS `float16` fields require the 16-bit float methods on `DataView`.
- **Live data.** Views reflect changes made through other views of the same storage.

### Structure-of-arrays views

| Factory                                    | Returns                                         |
| ------------------------------------------ | ----------------------------------------------- |
| `createMutableSchemaViewClassSoA(schema)`  | A view class with writable field properties.    |
| `createReadonlySchemaViewClassSoA(schema)` | A view class with getter-only field properties. |

- **Columns.** Pass one typed array per field, using the matching storage class from the field table. `SoAContainer<S>` describes the field-to-array map.
- **Record capacity.** Reserve one array element per record for numeric, boolean, and character fields. For a string field, reserve `count * maxLength` elements.
- **Record index.** Construct a view with `new View(columns, index)`. The index selects a record across all columns and defaults to `0`.
- **Column access.** Use the typed arrays directly for column-wide work.

### Layout helpers

| Function                              | Description                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------- |
| `alignmentOf(schema)`                 | Returns the largest field alignment in bytes, or `0` for an empty schema.             |
| `sizeOf(schema)`                      | Returns the byte stride of one AoS record, including padding.                         |
| `calculatePadding(offset, alignment)` | Returns the bytes needed to align a byte offset. An alignment of `0` adds no padding. |
| `normalizeSchema(schema)`             | Returns a new schema sorted by decreasing alignment, then decreasing field size.      |
| `hasSchemaFields(schema?)`            | Checks whether a schema is defined and contains fields.                               |
