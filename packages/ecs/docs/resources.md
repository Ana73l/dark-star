# Resources

A resource is an application object that the world creates and passes to systems. Use resources for services such as a renderer or for data structures such as a spatial index. Use a [singleton](components.md#singletons) for a fixed set of fields such as the match score or a grid's cell size.

Register each resource with the [world builder](world.md#configure-the-builder). Systems declare which resources they use in their parameter lists.

## Use a browser service on the main thread

A minimap needs a canvas context that several systems can use for drawing. This resource opens the context once. The drawing system clears the canvas and plots the positions it receives from a query. Add a `<canvas id="minimap">` to the application page and store positions in minimap coordinates for this example.

```js
import { assert, component, f32, query, read, resource, write } from '@dark-star/ecs';

const Position = component({ x: f32, y: f32 });
const Minimap = resource(() => {
	const canvas = document.getElementById('minimap');
	assert(canvas instanceof HTMLCanvasElement, 'The minimap needs a canvas');
	const context = canvas.getContext('2d');
	assert(context, 'A 2D canvas context is required');
	return context;
});

const drawMinimap = query()
	.with(Position)
	.select(read(Position))
	.system([write(Minimap)], (rows, minimap) => {
		const { width, height } = minimap.canvas;
		minimap.clearRect(0, 0, width, height);
		minimap.fillStyle = '#76c7ff';
		for (const [count, positions] of rows) {
			for (let row = 0; row < count; row++) {
				minimap.fillRect(positions.x[row], positions.y[row], 3, 3);
			}
		}
	});
```

Resources are main-thread-only by default. The scheduler keeps `drawMinimap` on main because it uses `Minimap`.

## Create a resource from dependencies

A tower defense game can keep an index of occupied cells to answer placement checks quickly. The cell size fits in a singleton. The occupied cells grow and shrink with the number of towers, so they live in a resource. Pass the singleton in the factory's dependency list.

<!-- language-tabs -->

#### JavaScript

```js
import { f32, read, resource, singleton } from '@dark-star/ecs';

const BuildRules = singleton({ cellSize: f32 });
const BuildGrid = resource([read(BuildRules)], ({ cellSize }) => {
	const occupiedCells = new Set();
	const cellAt = (x, y) => `${Math.floor(x / cellSize)},${Math.floor(y / cellSize)}`;

	return {
		clear() {
			occupiedCells.clear();
		},
		occupy(x, y) {
			occupiedCells.add(cellAt(x, y));
		},
		isOccupied(x, y) {
			return occupiedCells.has(cellAt(x, y));
		},
	};
});
```

#### TypeScript

```ts
import { f32, read, resource, singleton } from '@dark-star/ecs';

const BuildRules = singleton({ cellSize: f32 });
const BuildGrid = resource([read(BuildRules)], ({ cellSize }) => {
	const occupiedCells = new Set<string>();
	const cellAt = (x: number, y: number) => `${Math.floor(x / cellSize)},${Math.floor(y / cellSize)}`;

	return {
		clear() {
			occupiedCells.clear();
		},
		occupy(x: number, y: number) {
			occupiedCells.add(cellAt(x, y));
		},
		isOccupied(x: number, y: number) {
			return occupiedCells.has(cellAt(x, y));
		},
	};
});
```

<!-- /language-tabs -->

Register `BuildRules` with a positive `cellSize`, such as `4`. The world sets singleton values first, then creates resources in dependency order. Dependencies arrive as positional arguments in the order listed. A factory can also list another resource, such as a pathfinder that needs a level map.

Once all main-thread resources exist, the world calls their optional `init()` hooks in dependency order. If the map prepares its data in `init()`, the pathfinder can keep a reference to the map during creation and read the prepared data in its own `init()`.

## Declare read and write access

In the same module, rebuild the grid from tower positions. A separate system reads the grid to mark the player's placement preview as blocked. The grid stays up to date even when the last tower is removed because the rebuild system clears it before reading the query.

```js
import { component, query, system, u8, write } from '@dark-star/ecs';

const TowerPosition = component({ x: f32, y: f32 });
const BuildPreview = component({ x: f32, y: f32, blocked: u8 });
const towers = query()
	.with(TowerPosition)
	.select(read(TowerPosition));

const rebuildBuildGrid = system([towers, write(BuildGrid)], (rows, grid) => {
	grid.clear();
	for (const [count, positions] of rows) {
		for (let row = 0; row < count; row++) {
			grid.occupy(positions.x[row], positions.y[row]);
		}
	}
});

const checkBuildPreview = query()
	.with(BuildPreview)
	.select(write(BuildPreview))
	.system([read(BuildGrid)], (rows, grid) => {
		rows.each((preview) => {
			preview.blocked = grid.isOccupied(preview.x, preview.y) ? 1 : 0;
		});
	})
	.after(rebuildBuildGrid);
```

Several systems can read the same resource at once. A writer runs separately from other users of that resource. Use `.after()` when a reader needs the writer's result on the same tick. A bare resource parameter declares write access.

`read()` declares access to the scheduler. Call methods that leave the resource unchanged from readers. If a system accesses a resource's live dependencies through that instance, declare those accesses in the system's parameter list too. If separate resource descriptors access the same storage, use the `conflictsWith(other, access)` option to describe the overlap.

## Give workers their own instances

A crowd simulation can precompute the direction vectors for 256 headings. Every worker builds the same lookup table once, so the steering system can look up a vector per agent instead of calculating sine and cosine on every tick.

```js
import { component, f32, query, read, resource, u8, write } from '@dark-star/ecs';

const Heading = component({ index: u8 });
const Direction = component({ x: f32, y: f32 });
const HeadingVectors = resource(
	() => {
		const vectors = [];
		for (let index = 0; index < 256; index++) {
			const angle = index * (2 * Math.PI / 256);
			vectors.push({ x: Math.cos(angle), y: Math.sin(angle) });
		}
		return vectors;
	},
	{ mainThreadOnly: false },
);

const steerCrowd = query()
	.with(Heading, Direction)
	.select(read(Heading), write(Direction))
	.system([read(HeadingVectors)], (rows, vectors) => {
		for (const [count, headings, directions] of rows) {
			for (let row = 0; row < count; row++) {
				const vector = vectors[headings.index[row]];
				directions.x[row] = vector.x;
				directions.y[row] = vector.y;
			}
		}
	})
	.parallel();
```

`mainThreadOnly: false` makes the factory run in each world. Every dependency must also be available to workers. Each thread holds its own table here. This works well for small data that stays the same.

## Publish shared state

A navigation system can use a threat map to steer agents away from dangerous areas. Systems can record a threat in a map cell, and a later system can fade old threats over time. Put the map in shared memory so every thread sees the same cell values.

Implement `drainChanges()` and `applyChanges(delta)` as a pair. Here the delta is the initial buffer. The main instance allocates it in `init()`. Worker instances receive it and build their own typed-array views before the world creates resources that depend on the map.

| Hook | Purpose |
| --- | --- |
| `init()` | Prepare main-thread state after all resource factories have run. |
| `drainChanges()` | Return pending changes or `undefined` when there are none. |
| `applyChanges(delta)` | Apply the changes published by another thread. |

## Resource partitions

Split the map into sectors so each call of the [parallel system](systems.md#parallel-resource-systems) can update a different region. Every sector view covers a distinct range of cells in the same buffer.

<!-- language-tabs -->

#### JavaScript

**`threat-map.mjs`**

```js
import { resource } from '@dark-star/ecs';

const sectorCount = 16;
const cellsPerSector = 1024;

class ThreatMapStorage {
	sectors = [];
	#pendingBuffer;

	init() {
		const BufferType = typeof SharedArrayBuffer === 'function' ? SharedArrayBuffer : ArrayBuffer;
		const buffer = new BufferType(sectorCount * cellsPerSector * Float32Array.BYTES_PER_ELEMENT);
		this.applyChanges(buffer);
		this.#pendingBuffer = buffer;
	}

	drainChanges() {
		const buffer = this.#pendingBuffer;
		this.#pendingBuffer = undefined;
		return buffer;
	}

	applyChanges(buffer) {
		const cells = new Float32Array(buffer);
		this.sectors = Array.from({ length: sectorCount }, (_, index) => {
			const start = index * cellsPerSector;
			return cells.subarray(start, start + cellsPerSector);
		});
	}
}

export const ThreatMap = resource(() => new ThreatMapStorage(), { mainThreadOnly: false });
export const ThreatSectors = ThreatMap.partition((map) => map.sectors);
```

#### TypeScript

**`threat-map.mts`**

```ts
import { resource } from '@dark-star/ecs';
import type { ResourceChanges, ResourceLifecycle } from '@dark-star/ecs';

const sectorCount = 16;
const cellsPerSector = 1024;

class ThreatMapStorage implements ResourceLifecycle, ResourceChanges<ArrayBufferLike> {
	sectors: Float32Array[] = [];
	#pendingBuffer: ArrayBufferLike | undefined;

	init() {
		const BufferType = typeof SharedArrayBuffer === 'function' ? SharedArrayBuffer : ArrayBuffer;
		const buffer = new BufferType(sectorCount * cellsPerSector * Float32Array.BYTES_PER_ELEMENT);
		this.applyChanges(buffer);
		this.#pendingBuffer = buffer;
	}

	drainChanges() {
		const buffer = this.#pendingBuffer;
		this.#pendingBuffer = undefined;
		return buffer;
	}

	applyChanges(buffer: ArrayBufferLike) {
		const cells = new Float32Array(buffer);
		this.sectors = Array.from({ length: sectorCount }, (_, index) => {
			const start = index * cellsPerSector;
			return cells.subarray(start, start + cellsPerSector);
		});
	}
}

export const ThreatMap = resource(() => new ThreatMapStorage(), { mainThreadOnly: false });
export const ThreatSectors = ThreatMap.partition((map) => map.sectors);
```

<!-- /language-tabs -->

Register `ThreatMap` with the world. A system that records new threats can use `write(ThreatMap)` to update cells. The fading system uses `write(ThreatSectors)` to receive a single sector per call. The scheduler checks conflicts against the whole map. On one thread, the fading system processes sectors one at a time.

Changes to cells are visible through the existing shared views. If the map ever replaces its buffer, publish the replacement through the same hooks so workers can create fresh views at the next sync. The example uses `ArrayBuffer` when shared memory is unavailable.

An array works for a fixed set of regions. For a changing set, reuse a `ResourcePartitions<T>` collection with `length` and `at(index)`. All threads must agree on which region each index selects until the system finishes. An empty collection produces no work.

## Cleanup

Provide a synchronous `dispose()` hook through `ResourceLifecycle` when an instance owns something that needs to be released, such as a renderer or an input listener. Each world disposes its instances after the resources that depend on them.

See [`resource()`](https://ana73l.github.io/dark-star/api/dark-star/ecs/functions/resource/) and [`ResourceDescriptor`](https://ana73l.github.io/dark-star/api/dark-star/ecs/classes/resourcedescriptor/) in the API Reference.
