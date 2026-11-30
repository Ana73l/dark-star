# Resources

A resource is an object that systems can share. Use one for an input queue, a renderer, or a grid that grows as the simulation runs. Use a [singleton](components.md#singletons) for a single value with a fixed set of fields.

## Local resources

By default, a resource lives on the main thread. This resource holds the latest frame time and visible entity count. The app can update it after rendering. The system reads it through `read(FrameStats)`.

```js
import { read, resource, system } from '@dark-star/ecs';

const FrameStats = resource(() => ({ frameMs: 0, visible: 0 }));
const logFrameStats = system(
	[read(FrameStats)],
	(stats) => {
		console.log(stats.frameMs, stats.visible);
	}
)
	.rate(60);
```

Use local resources for app objects that belong on the calling thread, such as a canvas renderer, input queue, or simulation diagnostics.

## Resource dependencies

List the inputs to a resource's factory. The factory receives them in the same order. Here `Grid` reads the cell size from `MapSettings`. Then `SpawnRegion` uses the grid to find its starting column.

```js
import { f32, read, resource, singleton } from '@dark-star/ecs';

const MapSettings = singleton({ cellSize: f32 });
const Grid = resource([read(MapSettings)], (settings) => {
	const inverseCellSize = 1 / settings.cellSize;
	return {
		columnAt(x = 0) {
			return Math.floor(x * inverseCellSize);
		},
	};
});

const SpawnRegion = resource([Grid], (grid) => ({
	westColumn: grid.columnAt(128),
}));
```

The world fills in singleton values first. It then runs resource factories, creating each dependency before the resources that use it.

After all main-thread resources exist, the world calls their optional `init()` methods in the same order. If a dependency prepares data in `init()`, keep a reference to it and read that data from your own `init()`.

## Declare read and write access

Use `read(Resource)` when a system only inspects the object, and `write(Resource)` when it changes state. Passing the descriptor directly declares write access. This example separates a counter writer from a reporter.

```js
import { read, resource, system, write } from '@dark-star/ecs';

const MatchStats = resource(() => ({ ticks: 0 }));
const collect = system([write(MatchStats)], (stats) => {
	stats.ticks++;
});
const report = system(
	[read(MatchStats)],
	(stats) => {
		console.log('Match ticks:', stats.ticks);
	}
)
	.rate(120)
	.after(collect);
```

Several systems can read the same resource at once. A system that changes it runs separately from other users of that resource. Include other data that the system reads through the resource in its parameter list.

If two different resource descriptors access the same data, use `conflictsWith(other, access)` to tell the scheduler about the overlap. In a read-only system, call only methods that leave the resource unchanged.

## Give workers their own instances

Set `mainThreadOnly: false` when the factory can run in each worker. Each dependency must also be available to workers. An immutable lookup table is a useful case. Each thread creates the same values and can read them locally.

```js
import { resource } from '@dark-star/ecs';

const DragFactors = resource(
	() => Float32Array.of(1, 0.9, 0.8, 0.7),
	{ mainThreadOnly: false },
);
```

Each thread gets its own object. To make changes visible on other threads, share a buffer or send them an update.

## Publish shared state

Use `drainChanges()` and `applyChanges(delta)` together when workers need updates. A **delta** is the data one thread sends to describe a change. It can include a new shared buffer.

Main can allocate the first buffer in `init()`. Workers receive it before creating resources that depend on it. The ECS sends later updates between groups of systems.

| Hook | Purpose |
| --- | --- |
| `init()` | Prepare main-thread state after all resource factories have run. |
| `drainChanges()` | Return pending local changes or `undefined` when there are none. |
| `applyChanges(delta)` | Incorporate state published by a peer. |

`ResourceLifecycle` describes the optional `init()` method. `ResourceChanges<TDelta>` describes the two methods for sending and receiving updates. Threads that already share a buffer can see its writes through their existing views. When the buffer is replaced, send the new one so each thread can open new views.

## Resource partitions

Use `.partition(selectRegions)` to split a resource into regions. Each call of the system gets one region. Here every region is a different slice of the same counter buffer. The [parallel system](systems.md#parallel-resource-systems) receives one slice through `Chunks`.

<!-- language-tabs -->

#### JavaScript

**`counters.mjs`**

```js
import { resource } from '@dark-star/ecs';

const chunkCount = 8;
const rowsPerChunk = 128;

export const Counters = resource(() => {
	let pending;
	return {
		chunks: [],
		init() {
			const BufferType = typeof SharedArrayBuffer === 'function' ? SharedArrayBuffer : ArrayBuffer;
			const buffer = new BufferType(chunkCount * rowsPerChunk * Uint32Array.BYTES_PER_ELEMENT);
			this.applyChanges(buffer);
			pending = buffer;
		},
		drainChanges() {
			const buffer = pending;
			pending = undefined;
			return buffer;
		},
		applyChanges(buffer) {
			const counters = new Uint32Array(buffer);
			this.chunks = Array.from({ length: chunkCount }, (_, index) => {
				const start = index * rowsPerChunk;
				return counters.subarray(start, start + rowsPerChunk);
			});
		}
	};
}, { mainThreadOnly: false });

export const Chunks = Counters.partition((counters) => counters.chunks);
```

#### TypeScript

**`counters.mts`**

```ts
import { resource } from '@dark-star/ecs';

const chunkCount = 8;
const rowsPerChunk = 128;

export const Counters = resource(() => {
	let pending: ArrayBufferLike | undefined;
	return {
		chunks: [] as Uint32Array[],
		init() {
			const BufferType = typeof SharedArrayBuffer === 'function' ? SharedArrayBuffer : ArrayBuffer;
			const buffer = new BufferType(chunkCount * rowsPerChunk * Uint32Array.BYTES_PER_ELEMENT);
			this.applyChanges(buffer);
			pending = buffer;
		},
		drainChanges() {
			const buffer = pending;
			pending = undefined;
			return buffer;
		},
		applyChanges(buffer: ArrayBufferLike) {
			const counters = new Uint32Array(buffer);
			this.chunks = Array.from({ length: chunkCount }, (_, index) => {
				const start = index * rowsPerChunk;
				return counters.subarray(start, start + rowsPerChunk);
			});
		}
	};
}, { mainThreadOnly: false });

export const Chunks = Counters.partition((counters) => counters.chunks);
```

<!-- /language-tabs -->

An array works for a fixed set of regions. For a changing set, reuse a `ResourcePartitions<T>` collection with `length` and `at(index)`. All threads must agree on how many regions exist and which region is at each index. Change the set in an earlier system, before any thread starts processing it.

Use `read(Chunks)` or `write(Chunks)` in the system. The scheduler checks access against the whole resource. On one thread, the system processes one region at a time. An empty collection has no work to do.

See [`resource()`](https://ana73l.github.io/dark-star/api/dark-star/ecs/functions/resource/) and [`ResourceDescriptor`](https://ana73l.github.io/dark-star/api/dark-star/ecs/classes/resourcedescriptor/) in the API Reference.
