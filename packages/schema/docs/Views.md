# Views

## Summary

Views are generated classes that map schema fields to buffer-backed storage. AoS views use `DataView` plus a byte offset, while SoA views use an array container plus an index.

## API usage

```ts
import {
	createMutableSchemaViewClassAoS,
	createMutableSchemaViewClassSoA,
	float32,
	sizeOf
} from '@dark-star/schema';

const Vec3 = { x: float32, y: float32, z: float32 };

const AoSView = createMutableSchemaViewClassAoS(Vec3);
const SoAView = createMutableSchemaViewClassSoA(Vec3);

const buffer = new ArrayBuffer(sizeOf(Vec3));
const aos = new AoSView(new DataView(buffer));

aos.x = 1;
aos.y = 2;
aos.z = 3;

const arrays = {
	x: new Float32Array(4),
	y: new Float32Array(4),
	z: new Float32Array(4)
};

const soa = new SoAView(arrays, 0);
soa.x = 4;
soa.y = 5;
soa.z = 6;
```

```js
import {
	createMutableSchemaViewClassAoS,
	createMutableSchemaViewClassSoA,
	float32,
	sizeOf
} from '@dark-star/schema';

const Vec3 = { x: float32, y: float32, z: float32 };

const AoSView = createMutableSchemaViewClassAoS(Vec3);
const SoAView = createMutableSchemaViewClassSoA(Vec3);

const buffer = new ArrayBuffer(sizeOf(Vec3));
const aos = new AoSView(new DataView(buffer));

aos.x = 1;
aos.y = 2;
aos.z = 3;

const arrays = {
	x: new Float32Array(4),
	y: new Float32Array(4),
	z: new Float32Array(4)
};

const soa = new SoAView(arrays, 0);
soa.x = 4;
soa.y = 5;
soa.z = 6;
```

## Architecture

View instances carry hidden metadata used by field descriptors:
- AoS views include `__view` (DataView) and `__offset` (byte offset).
- SoA views include `__arrays` (typed array container) and `__index` (row index).

Descriptors use these fields to translate property access into buffer operations.

## Gotchas / Performance

- Treat `__view`, `__offset`, `__arrays`, and `__index` as internal implementation details.
- Avoid allocating new view instances in tight loops when possible.

## Related links

- [AoS](AoS.md)
- [SoA](SoA.md)
- [Fields](Fields.md)
