# Glossary

## Summary

Key terms used throughout the schema package.

## API usage

```ts
import { createMutableSchemaViewClassAoS, float32, sizeOf } from '@dark-star/schema';

const Vec2 = { x: float32, y: float32 };
const Vec2View = createMutableSchemaViewClassAoS(Vec2);

const buffer = new ArrayBuffer(sizeOf(Vec2));
const view = new Vec2View(new DataView(buffer));
view.x = 1;
view.y = 2;
```

```js
import { createMutableSchemaViewClassAoS, float32, sizeOf } from '@dark-star/schema';

const Vec2 = { x: float32, y: float32 };
const Vec2View = createMutableSchemaViewClassAoS(Vec2);

const buffer = new ArrayBuffer(sizeOf(Vec2));
const view = new Vec2View(new DataView(buffer));
view.x = 1;
view.y = 2;
```

## Architecture

Glossary terms refer to the schema layout and view generation model described in the AoS and SoA manuals.

## Terms

- **Field**: Descriptor that defines size, alignment, and view behavior for one property.
- **Schema**: Map from field names to field descriptors.
- **AoS**: Array-of-Structs layout stored in a `DataView`.
- **SoA**: Struct-of-Arrays layout stored in typed arrays.
- **View**: A class instance that reads and writes schema fields.
- **Alignment**: The byte boundary required for a field in AoS layouts.
- **Padding**: Extra bytes inserted to satisfy alignment rules.

## Gotchas / Performance

- Alignment and padding affect AoS size and cache behavior.

## Related links

- [AoS](AoS.md)
- [SoA](SoA.md)
- [Fields](Fields.md)
