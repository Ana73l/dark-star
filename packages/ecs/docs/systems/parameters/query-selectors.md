# Query selectors

A **query selector** gives a system the IDs and component data for a group of matching entities. Use a selector when the work starts with a group, such as every active checkpoint, and declare which components the callback reads or writes.

## Pass a selector to a system

This system finds the horizontal range covered by active checkpoints. `.with()` chooses the entities to include, and `.select()` chooses the data the callback receives. `ActiveCheckpoint` is a tag, so it only appears in the filter.

```js
import { component, f32, query, read, system, tag } from '@dark-star/ecs';

const Position = component({ x: f32, y: f32 });
const ActiveCheckpoint = tag();
const checkpointPositions = query()
	.with(ActiveCheckpoint, Position)
	.select(read(Position));

const reportCheckpointRange = system([checkpointPositions], (batches) => {
	let left = Infinity;
	let right = -Infinity;

	for (const [count, position] of batches) {
		for (let row = 0; row < count; row++) {
			left = Math.min(left, position.x[row]);
			right = Math.max(right, position.x[row]);
		}
	}

	if (left <= right) {
		console.log('Checkpoint range:', left, right);
	}
});
```

Each raw batch supplies a row count and one column view per selected component. Iterate only the first `count` rows, and copy any values the application needs later. For entity IDs, include `Entity` in the selection and read its ID column using the same row index. See [Iterate batches](../../queries.md#iterate-batches).

## Choose a primary query

Use `selector.system(callback)` to make a selector the system's primary input. A primary query that supports splitting can use `.parallel()` to distribute its batches across threads. Pass additional selectors alongside it when the system needs more data, such as a read-only query that finds neighbors of each entity in the primary query. See [Query systems](../../systems.md#query-systems).

When entities are spawned from an archetype, call `.select()` on that archetype to query for its component set. See [Archetypes](../../archetypes.md).
