# Systems and scheduling

Systems are functions with declared parameters. The scheduler uses these declarations to compute conflicts, ordering, and parallelism.

Key APIs:
- `system(params, fn)` creates a system.
- `before()` / `after()` set ordering constraints.
- `interval(seconds)` runs on a fixed wall-clock interval.
- `rate(ticks)` runs every N ticks.

Query-based systems created from `QuerySelector.system()` can opt into `.parallel()` if the parameters are worker-safe.

`read(Singleton)` is available to all shards of a parallel query system. When a query system declares `write(Singleton)`, `.parallel()` leaves it as an ordinary system. It runs one job over the full query and remains eligible for normal pooled placement on main or a worker. Other independent systems can still execute in the same stage.

Shards partition the primary query by page. A primary query with a single direct term like `ChildOf('$parent')` can be sharded. Each shard binds the target when it calls `iterate()` and sees only the matching pages it owns. Joins and multi-hop primary queries run as one job.

An ordinary parallel query can batch independent roots. Each shard can walk the graph from its own roots using an injected read-only selector and write results to its primary rows. Nested writes and nested reads that conflict with writes in the same system use the single-job fallback.

Between systems, queries, entity lookups, and singleton accessors declare reads and writes against the same component storage. The scheduler can share a stage between conflicting ordinary query selectors when their matching tables are disjoint.

## Resource partitions

Call `.partition()` on a resource descriptor to select an indexed collection. A system receives **one region per invocation** in the argument slot where the partition parameter was declared. Arrays work for fixed regions. A reusable `ResourcePartitions<T>` collection with `length` and `at(index)` can expose a changing set of active regions without constructing an array each tick.

```ts
import { createWorld, resource, system, write } from '@dark-star/ecs';

const chunkCount = 8;
const rowsPerChunk = 128;

const Counters = resource(() => {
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

const Chunks = Counters.partition((counters) => counters.chunks);
const increment = system([write(Chunks)], (chunk) => {
	for (let index = 0; index < chunk.length; index++) {
		chunk[index]++;
	}
}).parallel();

export default () => createWorld()
	.useThreads(4, import.meta.url)
	.registerResource(Counters)
	.registerSystem(increment)
	.build();
```

Register the parent resource and the system. `Chunks` is the system parameter that selects the writable views. During `build()`, main creates the backing buffer and publishes it to workers as a resource delta. `applyChanges()` builds the same indexed, disjoint views in each world. `subarray()` creates views over the shared buffer and each callback updates its own range.

### Access and ownership

A system has one partition source. A query system derives its shards from its primary query. A resource system selects its one indexed collection and can take stable inputs such as `read(Settings)` or a read-only query. The world validates the declared parameters during `build()`. It rejects competing partition sources and additional writes to unpartitioned resource, singleton, or query storage in a worker-capable resource system.

`read(Chunks)` and `write(Chunks)` declare the desired access. Passing `Chunks` directly declares write access. The scheduler compares these declarations against the entire parent resource, so a system that writes a chunk is ordered with systems that read or write `Counters`. Consumers of `read()` honor the read contract when calling methods on a custom region.

Keep writes inside each region. Every participating thread must see the same active length and index-to-region mapping until the system completes. A producer phase can change the active collection or publish new backing storage before a dependent phase runs. Use `drainChanges()` and `applyChanges(delta)` for replacements that workers need to bind.

### Execution

- An empty collection produces zero invocations.
- With `.parallel()`, a lone active region runs on the calling thread. Larger worker-capable workloads share the same job queue as query pages. The calling thread can claim jobs alongside workers.
- In a single-threaded world or a run without `.parallel()`, the executor processes the active regions serially on the running thread. A pending callback completes before that thread binds the next region.

The queue carries the system ID and region index. A worker selects its local collection when it claims its first region for a system in that stage, then uses those indices to bind the region argument. Keep the collection and its views reusable when the backing storage stays the same.
