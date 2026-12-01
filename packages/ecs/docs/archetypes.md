# Archetypes

An **archetype** is a reusable set of [components](components.md). When spawning an entity, the archetype supplies its initial component set. When building a [query](queries.md), it supplies the required components, so entities with additional components can match too.

For example, an editor can use one archetype to create map markers with a position and a tag and to query for all such markers. In storage, the ECS groups entities by their exact component sets.

## Define a reusable shape

Define `Marker` once so that every place in the application that creates a marker starts with `Position` and `MapMarker`.

```js
import { archetype, component, f32, tag } from '@dark-star/ecs';

const Position = component({ x: f32, y: f32 });
const MapMarker = tag();
const Marker = archetype(Position, MapMarker);
```

Register the individual components with the world and reuse the archetype wherever a system needs that shape.

## Extend an archetype

A destination marker also needs a label. Extend `Marker` with `DestinationLabel` so destinations carry the extra field while ordinary markers retain their original shape.

```js
import { string8 } from '@dark-star/ecs';

const DestinationLabel = component({ text: string8(24) });
const Destination = Marker.extend(DestinationLabel);
```

`extend()` appends the new components in order and returns a new archetype. Reusing one component twice in the combined shape is an error.

## Spawn and select related shapes

The editor can place a waypoint and a labeled destination through the same command API. A spawn starts with the archetype's exact component set, so the destination initializer receives views for its position and label. The shared marker tag adds no view.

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

A renderer can draw ordinary markers and labeled destinations in one pass. `Marker.select()` matches every entity with `Position` and `MapMarker`, including entities that have extra components. Use the selector to define a system or pass it as a system parameter.

```js
import { read } from '@dark-star/ecs';

const markerPositions = Marker.select(read(Position));
const listMarkers = markerPositions.system((rows) => {
	for (const [count, position] of rows) {
		for (let row = 0; row < count; row++) {
			console.log(position.x[row], position.y[row]);
		}
	}
});
```

Select only data components in the archetype and the built-in `Entity` ID when needed. Use a query builder to include data required by additional terms.

## Refine an archetype query

When ordinary markers and destinations need different treatment, start with `.query()` to require the archetype's components and add a filter for the label. Excluding the label finds ordinary markers, while requiring it makes the label available for selection.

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
