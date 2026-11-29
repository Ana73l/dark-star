# Quickstart

## Summary

Quickstart shows how to define a schema and build AoS and SoA views. The same schema can be used to back both layouts.

## API usage

### AoS view

```ts
import {
	createMutableSchemaViewClassAoS,
	float32,
	string8,
	sizeOf
} from '@dark-star/schema';

const Particle = { x: float32, y: float32, name: string8(8) };

const ParticleView = createMutableSchemaViewClassAoS(Particle);
const buffer = new ArrayBuffer(sizeOf(Particle));
const view = new ParticleView(new DataView(buffer));

view.x = 1.5;
view.y = -2.0;
view.name = 'p0';
```

```js
import {
	createMutableSchemaViewClassAoS,
	float32,
	string8,
	sizeOf
} from '@dark-star/schema';

const Particle = { x: float32, y: float32, name: string8(8) };

const ParticleView = createMutableSchemaViewClassAoS(Particle);
const buffer = new ArrayBuffer(sizeOf(Particle));
const view = new ParticleView(new DataView(buffer));

view.x = 1.5;
view.y = -2.0;
view.name = 'p0';
```

### SoA view

```ts
import {
	createMutableSchemaViewClassSoA,
	float32,
	string8
} from '@dark-star/schema';

const Particle = { x: float32, y: float32, name: string8(8) };

const ParticleView = createMutableSchemaViewClassSoA(Particle);
const arrays = {
	x: new Float32Array(16),
	y: new Float32Array(16),
	name: new Uint8Array(16 * 8)
};

const view = new ParticleView(arrays, 3);
view.x = 10;
view.y = 20;
view.name = 'p3';
```

```js
import {
	createMutableSchemaViewClassSoA,
	float32,
	string8
} from '@dark-star/schema';

const Particle = { x: float32, y: float32, name: string8(8) };

const ParticleView = createMutableSchemaViewClassSoA(Particle);
const arrays = {
	x: new Float32Array(16),
	y: new Float32Array(16),
	name: new Uint8Array(16 * 8)
};

const view = new ParticleView(arrays, 3);
view.x = 10;
view.y = 20;
view.name = 'p3';
```

## Architecture

AoS views use a `DataView` and a byte offset to read and write fields. SoA views use one typed array per field and an index into those arrays. Both view types share the same schema definition.

## Gotchas / Performance

- Use `sizeOf(schema)` to compute the AoS struct size before allocating buffers.
- Fixed-length strings are padded with zeros and truncate on write.
- SoA arrays must be sized for the maximum element count.

## Related links

- [Fields](Fields.md)
- [AoS](AoS.md)
- [SoA](SoA.md)
- [Views](Views.md)
- [Entities README](../../entities/README.md)
- [ECS README](../../ecs/README.md)
