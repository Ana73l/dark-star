# Schema Docs

## Summary

`@dark-star/schema` defines field descriptors and view factories for Array-of-Structs (AoS) and Struct-of-Arrays (SoA) layouts. It focuses on data layout, alignment, and buffer-backed access.

## API usage

```ts
import {
	createMutableSchemaViewClassAoS,
	createMutableSchemaViewClassSoA,
	float32,
	normalizeSchema,
	sizeOf
} from '@dark-star/schema';

const Point = normalizeSchema({ x: float32, y: float32 });

const AoSView = createMutableSchemaViewClassAoS(Point);
const buffer = new ArrayBuffer(sizeOf(Point));
const aos = new AoSView(new DataView(buffer));

aos.x = 1;
aos.y = 2;

const SoAView = createMutableSchemaViewClassSoA(Point);
const arrays = { x: new Float32Array(4), y: new Float32Array(4) };
const soa = new SoAView(arrays, 0);

soa.x = 3;
soa.y = 4;
```

```js
import {
	createMutableSchemaViewClassAoS,
	createMutableSchemaViewClassSoA,
	float32,
	normalizeSchema,
	sizeOf
} from '@dark-star/schema';

const Point = normalizeSchema({ x: float32, y: float32 });

const AoSView = createMutableSchemaViewClassAoS(Point);
const buffer = new ArrayBuffer(sizeOf(Point));
const aos = new AoSView(new DataView(buffer));

aos.x = 1;
aos.y = 2;

const SoAView = createMutableSchemaViewClassSoA(Point);
const arrays = { x: new Float32Array(4), y: new Float32Array(4) };
const soa = new SoAView(arrays, 0);

soa.x = 3;
soa.y = 4;
```

## Architecture

A schema is a map of field names to field descriptors. View class factories apply property descriptors for each field, so reads and writes map to buffer offsets (AoS) or array indices (SoA). Alignment rules control how fields are laid out in AoS structs and how large each struct is.

## Gotchas / Performance

- Use `normalizeSchema` to reduce padding in AoS layouts.
- `float16` requires `Float16Array` support in the runtime.
- `string8` and `string16` are fixed-length and may truncate values.

## Related links

### Getting Started

- [Quickstart](Quickstart.md)
- [Fields overview](Fields.md)

### Manuals

- [Fields](Fields.md)
- [Normalization](Normalization.md)
- [AoS views](AoS.md)
- [SoA views](SoA.md)
- [Views](Views.md)
- [Alignment and size](AlignmentAndSize.md)
- [Strings](Strings.md)

### FAQ / Glossary

- [Glossary](Glossary.md)
- [FAQ](FAQ.md)

### Cross-package

- [Entities README](../../entities/README.md)
- [Entities Docs](../../entities/docs/Docs.md)
- [ECS README](../../ecs/README.md)
- [ECS Docs](../../ecs/docs/Docs.md)
