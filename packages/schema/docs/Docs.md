# Binary schemas

A level file can store waypoint coordinates and labels in a binary buffer. Define a **schema** for those fields so a **view** can read and write the bytes through JavaScript properties. TypeScript infers the property types from the same schema.

## Install

Add the schema package to the code that creates or reads the binary records.

```sh
npm install @dark-star/schema
```

```sh
pnpm add @dark-star/schema
```

Use a runtime with [`Float16Array` support](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Float16Array).

## Choose a storage layout

Waypoint code might read a complete record, while a telemetry pass might update one field across every record. Choose a layout that keeps the data used together in adjacent memory.

| Layout | Choose it when | Input to the view |
| --- | --- | --- |
| [Array of structs (AoS)](AoS.md) | A file, message, or other format stores every field of a record together. | A `DataView` and a record's byte offset. |
| [Structure of arrays (SoA)](SoA.md) | Work frequently processes a single field across many records. | A typed array per field and a record index. |

Both layouts use the same field definitions, but each needs a view that matches the way its storage is arranged. A readonly view still reads live data, including changes made through another view of the same storage.

## Work with a buffer

To interpret existing bytes, the view needs the same field definitions and layout used to write them.

1. [Define the fields](Fields.md) and their storage widths.
2. For contiguous records, [calculate the stride and padding](AlignmentAndSize.md) before allocating the buffer.
3. Open a view over the bytes or columns. Write through a mutable view or use a readonly view to inspect the values.

See the [Schema API Reference](https://ana73l.github.io/dark-star/api/dark-star/schema/) for view factories and layout helpers.

## Cleanup

Unloading a level frees its binary data only when the application releases both the backing storage and its views, because every view retains a reference to that storage. For shared storage, each thread releases its own references.
