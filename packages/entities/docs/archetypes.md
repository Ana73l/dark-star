# Archetypes

Every projectile in a volley can start with the same components while carrying its own position and velocity values. An **archetype** captures the component combination, so `createEntity()` can use one definition for a single projectile or a whole volley.

[Entity storage](Docs.md)

## Spawn labeled map locations

Some map locations need a label as well as a position. Extend the base shape to add the label, then use the initializer's batch index to choose which location to write into each entity.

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

Several related entity types can share the same base components. Extend the base to add fields for each variant, then use the same initializer conventions for individual and bulk spawns.

- **Extension.** `extend()` returns a separate shape containing the original components followed by the additional components. Pass each component once per shape.
- **Registration.** Register the shape's components in each registry that uses it. Registration order can differ from shape order.
- **Single creation.** `createEntity(shape, initialize)` returns the entity ID.
- **Bulk creation.** `createEntity(count, shape, initialize)` returns `void`. The final initializer argument is the zero-based batch index.
- **Initializer arguments.** Writable data views follow shape order, skipping tags and the built-in `Entity` component. Use them synchronously within the callback. Perform structural changes after it returns.

See [Registry](registry.md) for lifecycle and component access.

See [`archetype()`](https://ana73l.github.io/dark-star/api/dark-star/entities/functions/archetype/) and [`Archetype`](https://ana73l.github.io/dark-star/api/dark-star/entities/classes/archetype/) in the API Reference.
