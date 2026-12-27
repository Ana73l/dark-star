# Prefabs

A **prefab** is a reusable recipe for creating entities in a [registry](registry.md). It describes the components, initial field values, and related entities to create together. A map editor can use the same recipe to place a single marker or import thousands of locations.

## Define a marker

A marker needs a position and a tag. A labeled marker adds a text field while keeping the position and tag from the original recipe.

```js
import { Registry, component, prefab, tag } from '@dark-star/entities';
import { f32, string8 } from '@dark-star/schema';

const Position = component({ x: f32, y: f32 });
const Visible = tag();
const Label = component({ text: string8(16) });

const Marker = prefab()
	.with(Position, { x: 2, y: 4 })
	.with(Visible);

const LabeledMarker = Marker.with(Label, { text: 'Entrance' });

const registry = new Registry();
registry.registerComponent(Position);
registry.registerComponent(Visible);
registry.registerComponent(Label);

const entrance = registry.createEntity(LabeledMarker);
console.log(registry.getComponent(entrance, Label)?.text); // Entrance
```

Register each component once per registry. Reuse the same descriptor across creations so the registry can resolve component IDs and column positions once. Each entity gets independent storage and its own live ID.

## Override selected fields

A second marker can use the same Y coordinate and change only its X coordinate and label. The initializer receives writable views in the order of the selection, with the defaults already applied.

```js
const exit = registry.createEntity(LabeledMarker, [Label, Position], (label, position) => {
	label.text = 'Exit';
	position.x += 8;
});

console.log(registry.getComponent(exit, Position)?.x); // 10
```

Use these views inside the synchronous callback. Wait until it returns to make structural changes such as adding a tag or destroying a marker.

## Create a batch

When importing a list of locations, pass its length first. The registry calls the initializer once per root and supplies the zero-based index as the last argument.

```js
const locations = [
	{ x: 2, y: 6, text: 'Bridge' },
	{ x: 6, y: 9, text: 'Trail fork' }
];

registry.createEntity(locations.length, LabeledMarker, [Position, Label], (position, label, index) => {
	const location = locations[index];
	position.x = location.x;
	position.y = location.y;
	label.text = location.text;
});
```

Use `registry.createEntity(count, LabeledMarker)` when every marker starts with the same values. Bulk creation returns `void`. If an initializer throws, completed roots remain in the registry and the failing instance is discarded.

## Derive a variant

A hidden location can reuse the marker’s default X coordinate and override Y. Each call returns a new descriptor, so the original recipe stays available.

```js
const HiddenMarker = LabeledMarker
	.without(Visible)
	.set(Position, { y: 12 })
	.meta({ name: 'HiddenMarker', description: 'A location awaiting discovery' });

const hidden = registry.createEntity(HiddenMarker);
console.log(registry.hasComponent(hidden, Visible)); // false
```

`.with()` adds a component once, `.set()` updates defaults for existing fields, and `.without()` drops a component and its defaults. The descriptor copies supplied values when declared. Variants start with fresh metadata, so apply `.meta()` last to supply a name, display name, or description.

## Create related entities

A signpost can own a separate sign that carries its label. An incoming [relationship](relationships.md) stores the pair on the sign, pointing to its post. `from()` places the sign’s selected views among the root initializer arguments.

```js
import { from, relationship } from '@dark-star/entities';

const MountedOn = relationship()
	.exclusive()
	.destroyWithTarget()
	.pageCapacity(1);

registry.registerComponent(MountedOn);

const Sign = prefab()
	.with(Label);
const Signpost = Marker.with(MountedOn.incoming(), Sign);

const post = registry.createEntity(Signpost, [Position, from(Sign, Label)], (position, label) => {
	position.x = 8;
	label.text = 'Campsite';
});

registry.destroyEntity(post);
```

`createEntity()` returns the post’s ID. The sign has its own ID, and `.destroyWithTarget()` removes it when the post is destroyed. To store the pair on the root instead, use `.outgoing()`. For a relationship with data, pass its initial values as a third argument to `.with()`.

Every occurrence of a related prefab creates a separate entity. A `from()` selection must identify exactly one occurrence, including in nested parts. Use distinct variants for repeated parts that need different overrides.

See [ECS prefabs](../../ecs/docs/prefabs.md) for deferred spawning with commands and querying the root component set.
