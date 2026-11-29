# AoS

## Summary

AoS views expose schema fields over a `DataView`. Each view instance points at a byte offset inside a buffer.

## API usage

```ts
import {
	createMutableSchemaViewClassAoS,
	createReadonlySchemaViewClassAoS,
	float32,
	sizeOf
} from '@dark-star/schema';

const Vec2 = { x: float32, y: float32 };
const MutableVec2 = createMutableSchemaViewClassAoS(Vec2);
const ReadonlyVec2 = createReadonlySchemaViewClassAoS(Vec2);

const stride = sizeOf(Vec2);
const buffer = new ArrayBuffer(stride * 2);
const view = new DataView(buffer);

const first = new MutableVec2(view, 0);
const second = new ReadonlyVec2(view, stride);

first.x = 1;
first.y = 2;

const x2 = second.x;
const y2 = second.y;
```

```js
import {
	createMutableSchemaViewClassAoS,
	createReadonlySchemaViewClassAoS,
	float32,
	sizeOf
} from '@dark-star/schema';

const Vec2 = { x: float32, y: float32 };
const MutableVec2 = createMutableSchemaViewClassAoS(Vec2);
const ReadonlyVec2 = createReadonlySchemaViewClassAoS(Vec2);

const stride = sizeOf(Vec2);
const buffer = new ArrayBuffer(stride * 2);
const view = new DataView(buffer);

const first = new MutableVec2(view, 0);
const second = new ReadonlyVec2(view, stride);

first.x = 1;
first.y = 2;

const x2 = second.x;
const y2 = second.y;
```

## Architecture

AoS views are classes with property descriptors per field. Each descriptor reads or writes the correct bytes at `__offset + fieldOffset` in the `DataView`. Field offsets are computed with alignment and padding rules.

## Gotchas / Performance

- Use `sizeOf(schema)` to compute the struct stride.
- AoS layouts are little-endian for multi-byte fields.
- Passing a shared `DataView` with different offsets avoids per-element allocations.

## Related links

- [SoA](SoA.md)
- [Views](Views.md)
- [Alignment and size](AlignmentAndSize.md)
- [Fields](Fields.md)
