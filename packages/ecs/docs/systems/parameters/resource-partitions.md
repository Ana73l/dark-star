# Resource partitions

A **resource partition** gives a system one region of a resource per invocation. Use it when the same operation can run independently on each region, such as fading old heat readings on separate tiles of a map.

## Process each region

Define a resource that owns the tiles, then call `.partition()` to select its collection of regions. Register `HeatMap` with the world and pass `HeatTiles` to the system. The callback receives one tile at a time.

```js
import { resource, system, write } from '@dark-star/ecs';

const HeatMap = resource(() => Array.from({ length: 16 }, () => new Float32Array(256)));
const HeatTiles = HeatMap.partition((map) => map);

const coolTile = system([write(HeatTiles)], (tile) => {
	for (let cell = 0; cell < tile.length; cell++) {
		tile[cell] = Math.max(0, tile[cell] - 0.1);
	}
});
```

An array works for a fixed number of tiles. For a changing collection, supply `length` and `at(index)`. An empty collection gives the system no invocations. Access to the partition counts as access to its parent resource, so a system that writes the whole map runs separately from systems that read or write its tiles.

## Split the work across threads

Use one partition parameter per system because it supplies the work list for that system. A primary query also supplies a work list, so use a separate system for work that starts with entity batches.

With a worker-capable resource, call `.parallel()` on the system to let the executor distribute active regions across threads. Make the index-to-region mapping agree on every thread until the system finishes, and keep each job's writes within its own region. The heat map above is local to main. See the shared-buffer example in [Resource partitions](../../resources.md#resource-partitions) for a map that workers can update together.
