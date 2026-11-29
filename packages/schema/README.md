# @dark-star/schema

Small, dependency-free schema utilities for defining data layouts and generating AoS and SoA views.

This package is runtime-agnostic and works in node, browser, deno, and electron.

## Install

```bash
pnpm add @dark-star/schema
```
```bash
npm i @dark-star/schema
```

## Quickstart

### AoS view

```ts
import {
	createMutableSchemaViewClassAoS,
	float32,
	string8,
	sizeOf
} from '@dark-star/schema';

const InvoiceLine = { price: float32, tax: float32, code: string8(8) };

const AoSView = createMutableSchemaViewClassAoS(InvoiceLine);
const buffer = new ArrayBuffer(sizeOf(InvoiceLine));
const view = new AoSView(new DataView(buffer));

view.price = 12.5;
view.tax = 1.5;
view.code = 'A1';
```

```js
import {
	createMutableSchemaViewClassAoS,
	float32,
	string8,
	sizeOf
} from '@dark-star/schema';

const InvoiceLine = { price: float32, tax: float32, code: string8(8) };

const AoSView = createMutableSchemaViewClassAoS(InvoiceLine);
const buffer = new ArrayBuffer(sizeOf(InvoiceLine));
const view = new AoSView(new DataView(buffer));

view.price = 12.5;
view.tax = 1.5;
view.code = 'A1';
```

### SoA view

```ts
import {
	createMutableSchemaViewClassSoA,
	float32,
	string8
} from '@dark-star/schema';

const InvoiceLine = { price: float32, tax: float32, code: string8(8) };

const SoAView = createMutableSchemaViewClassSoA(InvoiceLine);
const arrays = {
	price: new Float32Array(10),
	tax: new Float32Array(10),
	code: new Uint8Array(10 * 8)
};

const view = new SoAView(arrays, 3);
view.price = 7.25;
view.tax = 0.7;
view.code = 'B3';
```

```js
import {
	createMutableSchemaViewClassSoA,
	float32,
	string8
} from '@dark-star/schema';

const InvoiceLine = { price: float32, tax: float32, code: string8(8) };

const SoAView = createMutableSchemaViewClassSoA(InvoiceLine);
const arrays = {
	price: new Float32Array(10),
	tax: new Float32Array(10),
	code: new Uint8Array(10 * 8)
};

const view = new SoAView(arrays, 3);
view.price = 7.25;
view.tax = 0.7;
view.code = 'B3';
```

## Supported field types

| Type | Primary name | Aliases | Range / notes |
| --- | --- | --- | --- |
| int8 | `int8` | `i8` | -128 to 127 |
| uint8 | `uint8` | `u8` | 0 to 255 |
| int16 | `int16` | `i16`, `short` | -32768 to 32767 |
| uint16 | `uint16` | `u16`, `ushort` | 0 to 65535 |
| int32 | `int32` | `i32`, `int` | -2147483648 to 2147483647 |
| uint32 | `uint32` | `u32`, `uint` | 0 to 4294967295 |
| int64 | `int64` | `i64`, `long` | signed 64-bit integer |
| uint64 | `uint64` | `u64`, `ulong` | unsigned 64-bit integer |
| float16 | `float16` | `f16`, `half` | 16-bit float (Float16Array) |
| float32 | `float32` | `f32`, `float`, `number` | 32-bit float |
| float64 | `float64` | `f64`, `double` | 64-bit float |
| boolean | `boolean` | `bool` | stored as 0 or 1 in uint8 |
| char8 | `char8` |  | 8-bit char (truncated UTF-16) |
| char16 | `char16` |  | 16-bit char (UTF-16) |
| string8 | `string8(max)` |  | fixed-length 8-bit string |
| string16 | `string16(max)` |  | fixed-length 16-bit string |

## Docs

See [docs/Docs.md](docs/Docs.md) for the full documentation index and manuals.

## Related packages

- `@dark-star/entities` for storage and registries.
- `@dark-star/ecs` for worlds, systems, and queries.
