# Binary schemas

A schema describes what goes into a binary record. For example, a waypoint might have two floating-point coordinates and a text label. A view reads and writes those values as JavaScript properties. TypeScript gets their types from the schema.

## Install

```sh
npm install @dark-star/schema
```

```sh
pnpm add @dark-star/schema
```

Use a runtime with [`Float16Array` support](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Float16Array).

## Choose a storage layout

| Layout | Choose it when | Input to the view |
| --- | --- | --- |
| [Array of structs (AoS)](AoS.md) | A file, message, or other format stores every field of a record together. | A `DataView` and a record's byte offset. |
| [Structure of arrays (SoA)](SoA.md) | Work frequently processes a single field across many records. | A typed array per field and a record index. |

Use the same field definitions with either layout. Choose a view that matches the way the bytes are stored. A readonly view reads the latest values, including changes made through another view.

## Work with a buffer

1. [Define the fields](Fields.md) and their storage widths.
2. For contiguous records, [calculate the stride and padding](AlignmentAndSize.md) before allocating the buffer.
3. Open a view over the bytes or columns. Write through a mutable view or use a readonly view to inspect the values.

See the [Schema API Reference](https://ana73l.github.io/dark-star/api/dark-star/schema/) for view factories and layout helpers.

## Cleanup

Views retain references to the buffers or columns supplied at construction. Release references to both the views and their backing storage when the data is no longer needed. For shared storage, each thread releases its own references.
