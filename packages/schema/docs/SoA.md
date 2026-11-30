# Structure of arrays

A structure of arrays stores each field in a separate typed array. In the example below, `tick[1]` and `voltage[1]` belong to the same record. Use a view to read one record by its index, or work directly with an array to update one field across all records.

## Update a telemetry sample

Correct a voltage reading and set its alarm through a record view. The updated values appear in the backing columns.

<!-- language-tabs -->

#### JavaScript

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

#### TypeScript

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

<!-- /language-tabs -->

## Prepare the columns

| Factory                                    | Returns                                         |
| ------------------------------------------ | ----------------------------------------------- |
| `createMutableSchemaViewClassSoA(schema)`  | A view class with writable field properties.    |
| `createReadonlySchemaViewClassSoA(schema)` | A view class with getter-only field properties. |

- **Columns.** Pass one typed array per field, using the matching storage class from the field table. `SoAContainer<S>` describes the field-to-array map.
- **Record capacity.** Reserve one array element per record for numeric, boolean, and character fields. For a string field, reserve `count * maxLength` elements.
- **Record index.** Construct a view with `new View(columns, index)`. The index selects a record across all columns and defaults to `0`.
- **Column access.** Use the typed arrays directly for column-wide work.

Choose the backing array for each field from [the field table](Fields.md). Allocate enough space for the same number of records in every column. The view reads and writes the supplied arrays in place.
