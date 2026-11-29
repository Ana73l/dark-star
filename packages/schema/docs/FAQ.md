# FAQ

## Summary

Common questions about schema layout, view generation, and field behavior.

## API usage

```ts
import { createMutableSchemaViewClassSoA, float32 } from '@dark-star/schema';

const Vec2 = { x: float32, y: float32 };
const View = createMutableSchemaViewClassSoA(Vec2);

const arrays = { x: new Float32Array(4), y: new Float32Array(4) };
const view = new View(arrays, 0);
view.x = 1;
view.y = 2;
```

```js
import { createMutableSchemaViewClassSoA, float32 } from '@dark-star/schema';

const Vec2 = { x: float32, y: float32 };
const View = createMutableSchemaViewClassSoA(Vec2);

const arrays = { x: new Float32Array(4), y: new Float32Array(4) };
const view = new View(arrays, 0);
view.x = 1;
view.y = 2;
```

## Architecture

Questions relate to how schema fields map onto buffers and typed arrays, and how views interpret those layouts.

## FAQ

**When should `normalizeSchema` be used?**
Use it when struct layout order is flexible and you want to reduce padding.

**What is the difference between AoS and SoA?**
AoS groups all fields of a record together, while SoA groups each field into its own array. AoS is often better for per-entity operations, while SoA is often better for processing a single field across many entities.

**Does `float16` always work?**
No. It requires `Float16Array` support in the runtime.

**How are strings stored?**
Strings are fixed-length and padded with zeros. Values longer than the maximum length are truncated.

**Are 64-bit integers supported?**
Yes. `int64` and `uint64` map to `BigInt` values and use BigInt typed arrays in SoA layouts.

**Is the AoS layout little-endian?**
Yes. Multi-byte fields are read and written as little-endian in AoS views.

## Gotchas / Performance

- Avoid large fixed-length strings if memory density is important.
- SoA layouts can reduce cache misses for single-field processing.

## Related links

- [Fields](Fields.md)
- [Normalization](Normalization.md)
- [AoS](AoS.md)
- [SoA](SoA.md)
