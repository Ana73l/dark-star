# Archetypes

An archetype names a reusable combination of components. Define it once and pass it to `createEntity()` for single or bulk creation.

[Entity storage](Docs.md)

## Spawn labeled map locations

Extend the base shape with a label, then spawn the locations in one batch. The initializer uses the batch index to pick the location.

```js
import { Registry, archetype, component, tag } from '@dark-star/entities';
import { float32, string8 } from '@dark-star/schema';

const Position = component({ x: float32, y: float32 });
const Visible = tag();
const Label = component({ text: string8(16) });
const LabeledNode = archetype(Position, Visible)
	.extend(Label);

const registry = new Registry();
registry.registerComponent(Position);
registry.registerComponent(Visible);
registry.registerComponent(Label);

const locations = [
	{ x: 2, y: 4, text: 'Entrance' },
	{ x: 6, y: 9, text: 'Trail fork' }
];

registry.createEntity(locations.length, LabeledNode, (position, label, index) => {
	const { x, y, text } = locations[index];
	position.x = x;
	position.y = y;
	label.text = text;
});
```

## Create and extend shapes

- **Extension.** `extend()` returns a separate shape containing the original components followed by the additional components. Pass each component once per shape.
- **Registration.** Register the shape's components in each registry that uses it. Registration order can differ from shape order.
- **Single creation.** `createEntity(shape, initialize)` returns the entity ID.
- **Bulk creation.** `createEntity(count, shape, initialize)` returns `void`. The final initializer argument is the zero-based batch index.
- **Initializer arguments.** Writable data views follow shape order, skipping tags and the built-in `Entity` component. Use them synchronously within the callback. Perform structural changes after it returns.

See [Registry](registry.md) for lifecycle and component access.

See [`archetype()`](https://ana73l.github.io/dark-star/api/dark-star/entities/functions/archetype/) and [`Archetype`](https://ana73l.github.io/dark-star/api/dark-star/entities/classes/archetype/) in the API Reference.
