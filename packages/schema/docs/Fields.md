# Fields and schemas

Choose fields according to the values a record needs to store and the binary format it must follow. A schema can mix numeric, boolean, and text fields.

## Define a record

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

For text fields, `maxLength` counts the same units as JavaScript's `string.length`. Use `string8()` for values such as ASCII labels. Use `string16()` when the text needs the full 16-bit units. See [AoS records](AoS.md) for a waypoint with a text label.
