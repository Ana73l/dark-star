# Archetypes

An archetype gives a name to a reusable set of components. Use one when several systems spawn or query the same kind of entity. A world stores entities with identical component sets together.

## Define a reusable shape

A map marker has a position and a tag that identifies it as a marker.

```js
import { archetype, component, f32, tag } from '@dark-star/ecs';

const Position = component({ x: f32, y: f32 });
const MapMarker = tag();
const Marker = archetype(Position, MapMarker);
```

Keep component and archetype declarations shared across modules. The world registers the individual components. Use the `Marker` declaration from this snippet in the following examples.

## Extend an archetype

Add a component to a common shape. The original archetype is still available for ordinary markers. A destination can store a label in addition to its position.

```js
import { string8 } from '@dark-star/ecs';

const DestinationLabel = component({ text: string8(24) });
const Destination = Marker.extend(DestinationLabel);
```

`extend()` appends the new components in order and returns a new archetype. Reusing one component twice in the combined shape is an error.

## Spawn and select related shapes

Spawn exactly the declared component set. This system creates one waypoint marker and a destination. The destination initializer receives two data views. Tags have no initializer argument.

```js
import { EntityCommands, system } from '@dark-star/ecs';

const placeMarkers = system([EntityCommands], (commands) => {
	commands.spawn(Marker, (position) => {
		position.x = 10;
		position.y = 4;
	});
	commands.spawn(Destination, (position, label) => {
		position.x = 18;
		position.y = 7;
		label.text = 'Trailhead';
	});
});
```

For a batch, use `commands.spawn(count, Marker, initializer)`. The zero-based index is the last argument to the initializer. See [Initialized spawns](commands.md#initialized-spawns) for an example that uses that index.

## Select entities with an archetype

A selector from `Marker` matches ordinary markers, destinations, and any other entity that has `Position` and `MapMarker`. Turn it into a system or pass it as a parameter.

```js
import { read } from '@dark-star/ecs';

const markerPositions = Marker.select(read(Position));
const listMarkers = markerPositions.system((rows) => {
	rows.each((position) => {
		console.log(position.x, position.y);
	});
});
```

Select only data components in the archetype and the built-in `Entity` ID when needed. Use a query builder to include data required by additional terms.

## Refine an archetype query

Use `.query()` to get a builder with the archetype components required. Add terms to narrow the result. One selector below excludes destinations. The other requires the destination label.

```js
const ordinaryMarkers = Marker
	.query()
	.without(DestinationLabel)
	.select(read(Position));
const labeledMarkers = Marker
	.query()
	.with(DestinationLabel)
	.select(read(Position), read(DestinationLabel));
```

See [Queries](queries.md) for access and filters and [`archetype()`](https://ana73l.github.io/dark-star/api/dark-star/ecs/functions/archetype/) in the API Reference.
