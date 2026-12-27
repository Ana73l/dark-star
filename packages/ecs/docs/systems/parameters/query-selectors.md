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

## Retrieve an identified page

When a system receives a table ID and page ID from another source, call `rows.getPage(tableId, pageId)` to retrieve that page's selected columns directly. A spatial index can supply these IDs together with the rows affected by a region query. Use the optional membership revision argument when the source provides revision-tracked physical row indices.

The result uses the same count and column tuple as batch iteration, respects the selector's access and filter, and reuses the tuple between lookups. In a parallel primary query, only pages assigned to the current job are accessible. See [Access a specific page](../../queries.md#access-a-specific-page).

## Choose a primary query

Use `selector.system(callback)` to make a selector the system's primary input. A primary query that supports splitting can use `.parallel()` to distribute its batches across threads. Pass additional selectors alongside it when the system needs more data, such as a read-only query that finds neighbors of each entity in the primary query. See [Query systems](../../systems.md#query-systems).

Call `.select()` on a [prefab](../../prefabs.md#query-a-prefab) to match its root components, including entities created independently with those same components.
