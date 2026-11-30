# Layout and padding

In an array of structs, some fields must start at particular byte boundaries. For example, a 4-byte field starts at a multiple of four. The layout can leave unused bytes, called **padding**, to meet those requirements. The **stride** is the number of bytes from the start of one record to the start of the next.

## Reduce padding for a new format

Normalize the field order when defining a new binary format. Keep the existing field order when reading or writing an established format.

```js
import { float32, normalizeSchema, sizeOf, uint8 } from '@dark-star/schema';

const SensorRecord = { channel: uint8, value: float32, flags: uint8 };
const PackedSensorRecord = normalizeSchema(SensorRecord);

console.log(sizeOf(SensorRecord), sizeOf(PackedSensorRecord)); // 12 8
```

The example moves the 4-byte field first. The two byte-sized fields follow and the record rounds up to an 8-byte stride. Use the same ordered schema to encode data and read it back.

## Layout helpers

| Function                              | Description                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------- |
| `alignmentOf(schema)`                 | Returns the largest field alignment in bytes, or `0` for an empty schema.             |
| `sizeOf(schema)`                      | Returns the byte stride of one AoS record, including padding.                         |
| `calculatePadding(offset, alignment)` | Returns the bytes needed to align a byte offset. An alignment of `0` adds no padding. |
| `normalizeSchema(schema)`             | Returns a new schema sorted by decreasing alignment, then decreasing field size.      |
| `hasSchemaFields(schema?)`            | Checks whether a schema is defined and contains fields.                               |

See [Array of structs](AoS.md) for an example that uses the stride to address the second record.
