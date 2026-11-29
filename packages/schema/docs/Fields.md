# Fields

## Summary

Fields describe how individual properties are stored and accessed in AoS and SoA layouts. A schema is a map of names to field descriptors.

## API usage

```ts
import {
	boolean,
	char8,
	float32,
	int16,
	string16,
	uint32
} from '@dark-star/schema';

const Player = {
	id: uint32,
	active: boolean,
	grade: char8,
	health: int16,
	name: string16(16),
	speed: float32
};
```

```js
import {
	boolean,
	char8,
	float32,
	int16,
	string16,
	uint32
} from '@dark-star/schema';

const Player = {
	id: uint32,
	active: boolean,
	grade: char8,
	health: int16,
	name: string16(16),
	speed: float32
};
```

## Architecture

Each field supplies:
- Byte size and alignment for AoS layouts.
- The typed array constructor used in SoA layouts.
- Property descriptors that read and write values from `DataView` (AoS) or typed arrays (SoA).

Fields are pure descriptors and are safe to reuse across many schemas.

## Field catalog

Numeric fields (number):
- `int8` / `i8`
- `uint8` / `u8`
- `int16` / `i16` / `short`
- `uint16` / `u16` / `ushort`
- `int32` / `i32` / `int`
- `uint32` / `u32` / `uint`
- `float16` / `f16` / `half`
- `float32` / `f32` / `float` / `number`
- `float64` / `f64` / `double`

Bigint fields:
- `int64` / `i64` / `long`
- `uint64` / `u64` / `ulong`

Boolean field:
- `boolean` / `bool` (stored as 0 or 1)

Character fields:
- `char8` (8-bit code unit)
- `char16` (16-bit code unit)

Fixed-length strings:
- `string8(max)` (8-bit string with zero padding)
- `string16(max)` (16-bit string with zero padding)

## Gotchas / Performance

- `float16` requires `Float16Array` support in the runtime.
- `int64` and `uint64` use `BigInt` values.
- `string8` stores UTF-16 code units truncated to 8 bits.
- `string8` and `string16` are fixed length and truncate on write.

## Related links

- [Normalization](Normalization.md)
- [AoS](AoS.md)
- [SoA](SoA.md)
- [Strings](Strings.md)
- [Entities README](../../entities/README.md)
- [Entities Docs](../../entities/docs/Docs.md)
