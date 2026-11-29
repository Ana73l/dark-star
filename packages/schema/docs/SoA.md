# SoA

## Summary

SoA views expose schema fields over typed arrays. Each view instance points at an array index across all field arrays.

## API usage

```ts
import {
	createMutableSchemaViewClassSoA,
	createReadonlySchemaViewClassSoA,
	float32
} from '@dark-star/schema';

const Vec2 = { x: float32, y: float32 };
const MutableVec2 = createMutableSchemaViewClassSoA(Vec2);
const ReadonlyVec2 = createReadonlySchemaViewClassSoA(Vec2);

const arrays = {
	x: new Float32Array(8),
	y: new Float32Array(8)
};

const first = new MutableVec2(arrays, 0);
const second = new ReadonlyVec2(arrays, 1);

first.x = 5;
first.y = 6;

const x2 = second.x;
const y2 = second.y;
```

```js
import {
	createMutableSchemaViewClassSoA,
	createReadonlySchemaViewClassSoA,
	float32
} from '@dark-star/schema';

const Vec2 = { x: float32, y: float32 };
const MutableVec2 = createMutableSchemaViewClassSoA(Vec2);
const ReadonlyVec2 = createReadonlySchemaViewClassSoA(Vec2);

const arrays = {
	x: new Float32Array(8),
	y: new Float32Array(8)
};

const first = new MutableVec2(arrays, 0);
const second = new ReadonlyVec2(arrays, 1);

first.x = 5;
first.y = 6;

const x2 = second.x;
const y2 = second.y;
```

## Architecture

SoA views store a reference to the array container in `__arrays` and an `__index` that selects the row. Field descriptors read and write `__arrays[fieldName][__index]`.

## Gotchas / Performance

- All arrays must be preallocated to the desired element count.
- Use typed arrays that match each field type.
- SoA layouts are often cache-friendly for iterating a single field across many rows.

## Related links

- [AoS](AoS.md)
- [Views](Views.md)
- [Fields](Fields.md)
