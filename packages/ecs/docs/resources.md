# Resources

A **resource** is an application object managed by the [world](world.md) and passed to systems as a parameter. Resources give systems access to services and data structures that belong to the simulation as a whole, such as a renderer, an audio context, or a spatial index.

For example, a collision system can use a spatial grid resource whose storage grows as bodies enter the world. A [singleton](components.md#singletons) can hold fixed fields such as the grid's cell size.

## Use a browser service on the main thread

A minimap needs a canvas context that drawing systems can reuse. The resource factory opens the context once, and the drawing system reads positions from a query and plots them on that canvas. Provide a `<canvas id="minimap">` and positions in minimap coordinates for this example.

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

A tower defense game needs to check whether a cell is occupied before placing a tower. Store the cell size in a singleton and pass it as a dependency to the grid factory, which owns the set of occupied cells as towers come and go.

<!-- language-tabs -->

#### JavaScript

```js
import { f32, plugin, read, resource, singleton } from '@dark-star/ecs';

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

const buildGridPlugin = plugin((builder) => {
	builder
		.registerComponent(BuildRules, { cellSize: 4 })
		.registerResource(BuildGrid);
});
```

#### TypeScript

```ts
import { f32, plugin, read, resource, singleton } from '@dark-star/ecs';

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

const buildGridPlugin = plugin((builder) => {
	builder
		.registerComponent(BuildRules, { cellSize: 4 })
		.registerResource(BuildGrid);
});
```

<!-- /language-tabs -->

Add `buildGridPlugin` to the world builder with `addPlugin()` to register the rules and grid together. The world initializes singletons before creating resources, and it passes the dependencies to each factory as positional arguments in declaration order. A factory can also depend on another resource, such as a pathfinder that needs a level map.

## Configure a resource factory per world

Pass a creation callback as the second argument to `registerResource()` to select an implementation or configuration for a particular world. The callback receives the dependencies declared by the resource descriptor. Systems can continue to access the same descriptor, and other worlds can configure their own instances independently.

```ts
import { createWorld, resource } from '@dark-star/ecs';

const SearchSettings = resource(() => ({ range: 50 }));

const world = await createWorld()
	.registerResource(SearchSettings, () => ({ range: 100 }))
	.build();
```

For worker-capable resources, configure the factory in the shared bootstrap so worker worlds construct compatible instances.

## Initialize a resource asynchronously

Resource factories create instances synchronously. After all main-world instances exist, the world runs their optional `init()` hooks in dependency order. An `init()` hook can be synchronous or return a promise. A pathfinder factory can keep a reference to its map resource and read the prepared map data in the pathfinder's own `init()`.

A resource can load level data during initialization. In this example, `build()` waits for the level's binary height grid to load.

```js
import { assert, createWorld, resource } from '@dark-star/ecs';

class LevelHeights {
	values = new Float32Array(0);

	async init() {
		const response = await fetch('/levels/heights.bin');
		assert(response.ok, 'Could not load level heights');
		this.values = new Float32Array(await response.arrayBuffer());
	}
}

const Heights = resource(() => new LevelHeights());

const world = await createWorld()
	.registerResource(Heights)
	.build();
```

The world waits for resource initialization before running [`Startup` systems](systems/phases.md) or initializing ECS worker worlds. If an `init()` hook throws or rejects, `build()` rejects and the world disposes the resources it created.

## Declare read and write access

The placement preview needs the grid rebuilt before it can tell the player whether a cell is blocked. Give the rebuild system write access and the preview system read access. The rebuild clears the grid before adding current towers, so removing the last tower leaves an empty grid.

```js
import { component, f32, query, read, system, u8, write } from '@dark-star/ecs';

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
		for (const [count, preview] of rows) {
			for (let row = 0; row < count; row++) {
				preview.blocked[row] = grid.isOccupied(preview.x[row], preview.y[row]) ? 1 : 0;
			}
		}
	})
	.after(rebuildBuildGrid);
```

Several systems can read the same resource at once. A writer runs separately from other users of that resource. Use `.after()` when a reader needs the writer's result on the same tick. A bare resource parameter declares write access.

`read()` tells the scheduler that the callback will leave the resource unchanged. Use methods that honor that declaration. If a system also accesses live dependencies through the resource instance, declare those accesses in the parameter list. Use `conflictsWith(other, access)` when separate resource definitions access the same storage.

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

With `mainThreadOnly: false`, the factory runs in each world, so its dependencies must also be available to workers. Each thread builds its own table, which works well for a small set of values that stays the same.

## Publish shared state

A threat map can steer agents away from danger while another system fades old threats. Put the cells in shared memory so each thread can use a view of the same bytes. When the map first allocates or later replaces that buffer, publish its reference so workers know which memory to use.

Implement `drainChanges()` and `applyChanges(delta)` as a pair for resources that publish changes. The map's first delta is the buffer allocated by the main instance in `init()`. Worker instances receive it and create their own typed-array views before worker resources that depend on the map are created.

| Hook | Purpose |
| --- | --- |
| `init()` | Prepare main-world state after all resource factories have run. The world awaits the hook before publishing initial changes to workers. |
| `drainChanges()` | Return pending changes or `undefined` when there are none. |
| `applyChanges(delta)` | Apply the changes published by another thread. |

## Resource partitions

Threats in different sectors can fade independently. Split the map into views over disjoint cell ranges, so each invocation of the [parallel system](systems.md#parallel-resource-systems) can update its sector safely.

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
import { resource, type ResourceChanges, type ResourceLifecycle } from '@dark-star/ecs';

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

A renderer or input service may hold objects that the world cannot release on its own. Provide a synchronous `dispose()` hook through `ResourceLifecycle` to release them when the world shuts down. The world disposes dependents first so their dependencies remain usable during cleanup.

See [`resource()`](https://ana73l.github.io/dark-star/api/dark-star/ecs/functions/resource/) and [`ResourceDescriptor`](https://ana73l.github.io/dark-star/api/dark-star/ecs/classes/resourcedescriptor/) in the API Reference.
