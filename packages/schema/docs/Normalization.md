# Normalization

## Summary

`normalizeSchema` returns a new schema with fields ordered to reduce padding in AoS layouts. It is optional but often improves memory density.

## API usage

```ts
import { float32, normalizeSchema, sizeOf, uint8 } from '@dark-star/schema';

const Raw = { a: uint8, b: float32, c: uint8 };
const rawSize = sizeOf(Raw);

const Normalized = normalizeSchema(Raw);
const normalizedSize = sizeOf(Normalized);
```

```js
import { float32, normalizeSchema, sizeOf, uint8 } from '@dark-star/schema';

const Raw = { a: uint8, b: float32, c: uint8 };
const rawSize = sizeOf(Raw);

const Normalized = normalizeSchema(Raw);
const normalizedSize = sizeOf(Normalized);
```

## Architecture

Normalization sorts fields by alignment and size. Larger and more strictly aligned fields are placed first, which reduces padding between fields and at the end of the struct.

## Gotchas / Performance

- Normalization changes field order but preserves field names and types.
- If external formats depend on a specific layout, do not normalize.

## Related links

- [Fields](Fields.md)
- [Alignment and size](AlignmentAndSize.md)
- [AoS](AoS.md)
- [SoA](SoA.md)
