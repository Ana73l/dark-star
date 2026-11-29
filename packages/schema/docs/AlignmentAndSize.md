# Alignment and size

## Summary

Alignment controls padding in AoS layouts. `alignmentOf` returns the maximum alignment in a schema, and `sizeOf` computes the final struct size including padding.

## API usage

```ts
import { alignmentOf, calculatePadding, float32, sizeOf, uint8 } from '@dark-star/schema';

const Mixed = { a: uint8, b: float32, c: uint8 };

const alignment = alignmentOf(Mixed);
const size = sizeOf(Mixed);
const padding = calculatePadding(3, 4);
```

```js
import { alignmentOf, calculatePadding, float32, sizeOf, uint8 } from '@dark-star/schema';

const Mixed = { a: uint8, b: float32, c: uint8 };

const alignment = alignmentOf(Mixed);
const size = sizeOf(Mixed);
const padding = calculatePadding(3, 4);
```

## Architecture

AoS fields are laid out in order. Each field starts at the next aligned offset, and the struct size is padded to the maximum alignment in the schema. This ensures that arrays of structs remain aligned.

## Gotchas / Performance

- Use `normalizeSchema` to minimize padding when layout order is flexible.
- An empty schema has size 0 and alignment 0.

## Related links

- [Normalization](Normalization.md)
- [AoS](AoS.md)
- [Fields](Fields.md)
