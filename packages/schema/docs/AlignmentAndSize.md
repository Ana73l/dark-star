# Layout and padding

A one-byte flag followed by a field that needs four-byte alignment leaves a gap before that field. An array of structs uses **padding** to fill those gaps so each field begins at the right boundary. Padding counts toward the **stride**, the byte distance between two record starts.

## Reduce padding for a new format

When the application controls a new binary format, grouping fields by alignment can make every record smaller. Use `normalizeSchema()` for that layout, while preserving the specified order for an established format.

```js
import { float32, normalizeSchema, sizeOf, uint8 } from '@dark-star/schema';

const SensorRecord = { channel: uint8, value: float32, flags: uint8 };
const PackedSensorRecord = normalizeSchema(SensorRecord);

console.log(sizeOf(SensorRecord), sizeOf(PackedSensorRecord)); // 12 8
```

The example moves the 4-byte field first. The two byte-sized fields follow and the record rounds up to an 8-byte stride. Use the same ordered schema to encode data and read it back.

## Layout helpers

A record allocator needs the full stride, while a nested layout may also need to know where an aligned field can start. Use the layout helpers to calculate those values from the schema.

| Function                              | Description                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------- |
| `alignmentOf(schema)`                 | Returns the largest field alignment in bytes, or `0` for an empty schema.             |
| `sizeOf(schema)`                      | Returns the byte stride of one AoS record, including padding.                         |
| `calculatePadding(offset, alignment)` | Returns the bytes needed to align a byte offset. An alignment of `0` adds no padding. |
| `normalizeSchema(schema)`             | Returns a new schema sorted by decreasing alignment, then decreasing field size.      |
| `hasSchemaFields(schema?)`            | Checks whether a schema is defined and contains fields.                               |

See [Array of structs](AoS.md) for an example that uses the stride to address the second record.
