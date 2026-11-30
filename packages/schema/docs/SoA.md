# Structure of arrays

A calibration pass can adjust a batch of voltage readings without touching the sample times. A **structure of arrays** gives each field its own typed array. For numeric fields, `tick[1]` and `voltage[1]` belong to the same sample. A view brings those fields together when the application needs one record.

## Update a telemetry sample

To correct a single sample, open a view at its index and set its voltage and alarm together. The view writes directly to the backing columns, so reads from the arrays reflect the correction.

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

Every column must have room for the same number of samples. Allocate by field type and capacity so each record index can resolve all its fields.

| Factory                                    | Returns                                         |
| ------------------------------------------ | ----------------------------------------------- |
| `createMutableSchemaViewClassSoA(schema)`  | A view class with writable field properties.    |
| `createReadonlySchemaViewClassSoA(schema)` | A view class with getter-only field properties. |

- **Columns.** Pass one typed array per field, using the matching storage class from the field table. `SoAContainer<S>` describes the field-to-array map.
- **Record capacity.** Reserve one array element per record for numeric, boolean, and character fields. For a string field, reserve `count * maxLength` elements.
- **Record index.** Construct a view with `new View(columns, index)`. The index selects a record across all columns and defaults to `0`.
- **Column access.** Use the typed arrays directly for column-wide work.

Choose the backing array for each field from [the field table](Fields.md). Keep the arrays available for as long as the view needs to read and write them.
