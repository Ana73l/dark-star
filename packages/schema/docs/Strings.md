# Strings

## Summary

The schema package provides fixed-length string and character fields. These fields store UTF-16 code units and use zero padding for unused bytes.

## API usage

```ts
import { char16, char8, string16, string8 } from '@dark-star/schema';

const Labels = {
	shortTag: char8,
	category: char16,
	name8: string8(8),
	name16: string16(16)
};
```

```js
import { char16, char8, string16, string8 } from '@dark-star/schema';

const Labels = {
	shortTag: char8,
	category: char16,
	name8: string8(8),
	name16: string16(16)
};
```

## Architecture

- `char8` stores one UTF-16 code unit truncated to 8 bits.
- `char16` stores one UTF-16 code unit in 16 bits.
- `string8(max)` stores `max` bytes, with zero padding and truncation.
- `string16(max)` stores `max` 16-bit code units, with zero padding and truncation.

## Gotchas / Performance

- `string8` truncates UTF-16 code units to 8 bits.
- Strings are fixed length and do not store length metadata.
- Large fixed strings increase AoS struct size and SoA array size.

## Related links

- [Fields](Fields.md)
- [AoS](AoS.md)
- [SoA](SoA.md)
