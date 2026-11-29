# ECS benchmarks

Build the packages and run the matrix. The benchmark imports the generated package entries.

```sh
pnpm run build
pnpm run benchmark --preset=quick
pnpm run benchmark --preset=standard
```

The standard preset runs 1,080 cases per runtime. It uses 10,000, 100,000, and 1,000,000 entities, with 1 or 32 archetypes and 2 or 8 movement components, and compares uniform layouts with mixed layouts that store additional unselected data. The quick preset runs 248 cases with 1,000 and 10,000 entities and fewer samples. Use the filters below to focus on a workload or execution mode.

## Scenarios

| Scenario      | Timed work                                                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `scan`        | Update X and Y for each position/velocity pair. Compare direct query iteration and the ECS system modes.                                                                 |
| `pipeline`    | Run velocity integration followed by a dependent system that copies movement into position.                                                                              |
| `independent` | Update two disjoint sets of movement components in separate systems. This case uses four or more movement components.                                                    |
| `frame`       | Run the movement pipeline and toggle a data component on a fixed subset of entities using deferred commands. The timing includes committing those changes.               |
| `components`  | Time attach and detach separately for both a tag and a data component. Compare registry calls, local command buffering, and command buffering with live worker replicas. |
| `entities`    | Time spawning and despawning separately against a populated world. The spawned cohort reuses the configured archetypes.                                                  |
| `lookup`      | Look up entities by ID in deterministic shuffled order and update one component field.                                                                                   |

Raw iteration loops over page batches and indexes typed arrays, like the tower-defense velocity system. The `each` variant performs the same update through row views. Both process the same total entity count per case.

The `single` mode uses a one-thread world. `pooled` runs ordinary systems in a world with ECS workers. A lone ordinary system executes locally, while independent systems can share a stage queue. `parallel` enables query sharding. Dispatch counters count calls to the pool. A shared stage can send a queue request to several workers, and the calling thread can claim jobs from the same queue.

The archetype count describes the initial population. Component churn can create additional archetypes. Movement component width counts the selected position/velocity pairs, and the pipeline adds a position output column. Mixed layouts add one or two cold columns to some archetypes. Results include the actual maximum number of stored data columns.

## Focused runs

```sh
# Compare traversal and scheduler costs from 100K to 1M entities.
pnpm run benchmark --scenarios=scan --counts=100000,1000000 --archetypes=1,32 --components=2,8 --layouts=uniform

# Compare two worker counts on the full movement tick.
pnpm run benchmark --scenarios=frame --counts=10000,100000 --archetypes=32 --components=4 --workers=2,4 --churn=0.1,1,10

# Print raw samples and metrics as newline-delimited JSON for external tools.
node benchmarks/cli.mjs --scenarios=components,entities,lookup --counts=100000,1000000 --json
```

Use `--help` for the filters. Results appear in a console table by default. `--workers` counts ECS workers in addition to the calling thread. The suite creates a fresh world for each case and runs cases serially.

Use `--runtime=node`, `--runtime=deno`, `--runtime=chromium`, or `--runtime=all`. Set `ECS_DENO_BIN` to use a Deno executable outside PATH. Chromium uses Playwright's browser by default, and `ECS_CHROMIUM_BIN` selects a local executable. The Chromium runner serves the built worker modules to a cross-origin-isolated page through Playwright request routing.

## Relationship queries

Run these scenarios explicitly to measure graph work from binding through the final write.

```sh
pnpm run benchmark --scenarios=graph-pages,graph-roots --counts=10000,100000,1000000 --archetypes=32 --components=2 --layouts=uniform,mixed --workers=4,8 --modes=single,parallel --loops=raw --warmup=10 --samples=30
```

- `graph-pages` binds one parent and updates its children. A second parent holds a smaller set of children with the same components. Verification checks that the second parent's positions are unchanged.
- `graph-roots` batches up to 2,048 independent roots. Each root walks two hops, reads its leaves, and writes a sum back to its own row.
- The entity count counts the leaves being processed. Actual table counts can exceed the archetype setting because distinct pair targets form distinct tables. The mixed layout widens storage and runs an independent write system in the same tick.

## Integrated arena frames

```sh
pnpm run benchmark --runtime=chromium --scenarios=arena --counts=10000,50000,100000,200000,500000,1000000 --archetypes=32 --layouts=mixed --workers=4,8 --modes=single,parallel --loops=raw --warmup=60 --samples=240
```

One ECS world runs steering, movement, a shared spatial grid, circle contact detection and response, damage, lifetime expiry, bulk respawn, viewport culling, and render extraction. Each actor resolves its closest contact in a single pass. Expired actors are replaced every frame as needed, and sampling includes the final command commit. The arena uses five simulation columns and an extra cold column in half the archetypes in mixed mode. The `--components` and `--churn` filters apply to other scenarios.

The movement system records each actor's cell. A main-thread pass groups actors into horizontal bands, then resource partition jobs pack each band into contiguous cell spans. After collision response, a second partitioned system culls ranges of actors and writes visible vertices to shared staging storage. The main thread joins those ranges into the renderer's upload buffer.

Chromium uploads the visible actors and draws them as points to a 1280×720 WebGL 2 framebuffer. A one-pixel readback includes draw completion in each sample. Node runs the same simulation and CPU-side vertex extraction. The fixed 60 Hz timestep advances as quickly as the benchmark can run, without display pacing or presentation. The JSON output includes the graphics backend, average grid/extraction/draw time including warmup, replacement count, and final state checksum.

## Spatial simulation frames

```sh
pnpm run benchmark --scenarios=octree-ecs,octree-pack --spatial=stable,moving,combat --counts=200000,500000,1000000 --archetypes=2 --layouts=mixed --workers=4,8 --modes=single,parallel --loops=raw --warmup=5 --samples=12
```

The two scenarios run the same native ECS systems for motion, sphere and axis-aligned box contacts, velocity response, hit accounting, viewport culling, and render extraction. Each active body resolves its deepest contact with a single bounded velocity adjustment. Each seeded run assigns the same positions, velocities, and collision shapes by stable body slot. The scene uses at least two base archetypes to cover both sphere and box components.

| Scene | Body distribution and activity |
| --- | --- |
| `stable` | Uniform placement. Spheres are static and boxes move inside their original cells. |
| `moving` | Uniform placement. All bodies move freely and can cross leaf boundaries. |
| `combat` | Two thirds of the starting bodies occupy a smaller central volume. All bodies move faster and accumulate hits as contacts are resolved. |

`octree-ecs` stores bounds and tree edges on node entities and groups bodies by an `InNode` relationship. The benchmark caches destinations and moves a crossing body directly to its new table once in an ordered main-thread system. `octree-pack` keeps the same bodies in their original archetypes and updates a packed shared resource with dense member spans. Both seed nearby bodies together, use loose cells to reduce relocation frequency, address candidate leaves directly for short-range contacts, and walk the tree to extract visible bodies. For collision detection, each worker reuses small leaf-local bins filled from the current index on first use each frame. The same topology is used for both, with a budget of 8,192 leaf and base-archetype combinations. With two base archetypes this caps the depth at four.

Node measures CPU-side render extraction. Chromium also uploads visible bodies and draws points to the same offscreen WebGL framebuffer as the arena. The JSON adds per-frame averages for membership updates with synchronization, extraction, and drawing, along with relocation totals and index storage. These averages include warmup. The harness verifies octree membership, viewport counts, sampled contacts against a brute-force search, and matching outcomes across indexes and execution modes.

## Pair-once collision frames

```sh
pnpm run benchmark --scenarios=grid-pairs --counts=200000,500000,1000000 --archetypes=2 --layouts=mixed --spatial=moving,combat,density --modes=direct,single,parallel --workers=8 --loops=raw
```

`grid-pairs` uses one fine grid across its modes. Movement calculates cell keys, the calling thread buckets awake slots by slab, and slab jobs pack contiguous spans of positions, extents, and shape kinds. Collision search visits occupied cells and tests each surviving unordered body pair once. Slab jobs own disjoint results and write cross-slab contacts into separate scratch spans. The response pass merges the deepest contacts with deterministic slot ordering for ties. Direct mode uses plain typed arrays and the same seed, movement, grid, collision, response, and drawing code as the ECS modes.

The parallel benchmark runs light packing and detection stages on the calling thread. For larger stages it groups adjacent slabs by awake-body count for packing and estimated candidate work for detection. Dense all-awake scenes can use one grid plane per slab to balance work over more cores. Sleeping scenes use slabs at least two planes deep so each sleeper has one possible remote writer. When the grid averages more than one awake body per cell, packing orders each cell by X. Detection can then clip large candidate spans to the maximum possible contact distance along that axis. The pair scan stores the winning partner and depth. The response calculates the normal for the selected contact.

The pair scan checks for Z separation before loading X and Y. In awake-only scenes the response reads both contact positions from the packed grid. Mixed scenes use source positions so bodies woken during detection can respond in the same tick.

The `moving` and `combat` scenes keep the original seed, volume, and response from `octree-pack`. The `density` scene increases the volume in proportion to the body count, anchored at the 200k moving case. At 200k, `density` and `moving` generate the same scene. Node includes CPU render extraction. Chromium includes WebGL upload, draw, and readback.

The benchmark checks matching final state across the variants and compares sampled contacts to a brute-force calculation. JSON output includes grid packing and collision search times, worker dispatch counts, and separate counts for pairs examined and skipped by span pruning. The collision time spans the first slab start to the last slab finish, including time between tasks. Stage averages include warmup frames.

[Node and Chromium comparison results](./results-2026-11-27-grid-pairs.md)

[Slab scheduling and candidate pruning results](./results-2026-11-27-grid-scheduling.md)

The `parallel` mode submits the registered slab systems to the ECS stage queue. The calling thread and workers can claim jobs together.

[Shared queue comparison results](./results-2026-11-27-resource-job-queue.md)

`partitioned` runs the same slab groupings with one registered system per phase through `resource.partition()` and `.parallel()`. Compare it with the manually registered slab systems in `parallel` mode.

```sh
pnpm run benchmark --runtime=node --scenarios=grid-pairs --spatial=density,combat --counts=10000,200000,500000,1000000 --archetypes=2 --layouts=mixed --workers=8 --modes=parallel,partitioned --loops=raw --warmup=6 --samples=16
```

Use `--runtime=chromium` to include the WebGL draw. Reversing the mode order helps check how the comparison varies between runs.

[Resource partition scheduling benchmark results](./results-2026-11-28-resource-partitions.md)

### Comparison with Cannon-es and Rapier 3D

The Node comparison uses the same seeded 3D spheres and axis-aligned boxes, position updates, deepest-contact response, and CPU culling in each mode. Cannon-es supplies AABB pairs through its sweep-and-prune broad phase. Rapier supplies sensor intersections from its collision pipeline. The adapters reduce those pairs using the shared depth and response rules. Each run checks that final checksums, contact totals, and visibility match across the engines.

Install the optional, pinned comparison engines into a separate directory and point `ECS_PHYSICS_DEPS` at it.

```powershell
npm install --prefix benchmarks/.physics-libs --no-package-lock cannon-es@0.20.0 @dimforge/rapier3d-compat@0.19.3
$env:ECS_PHYSICS_DEPS = (Resolve-Path benchmarks/.physics-libs).Path
node benchmarks/physics-compare.mjs --spatial=density,combat --counts=1000,10000,50000 --workers=8 --warmup=6 --samples=12
node benchmarks/physics-compare.mjs --engines=dark-star,rapier --spatial=density,combat --counts=100000,200000,500000 --workers=8,16 --warmup=4 --samples=10
```

[Optimization and engine comparison results](./results-2026-11-28-physics.md)

The standard and SIMD Rapier builds can also be measured together. This run pins both to the same release and uses one thread per Rapier build.

```powershell
npm install --prefix benchmarks/.physics-libs --no-package-lock @dimforge/rapier3d-compat@0.21.0 @dimforge/rapier3d-simd-compat@0.21.0
$env:ECS_PHYSICS_DEPS = (Resolve-Path benchmarks/.physics-libs).Path
node benchmarks/physics-compare.mjs --engines=dark-star,rapier,rapier-simd --spatial=density,combat --counts=1000,10000,50000,100000,200000 --workers=8,16 --warmup=4 --samples=8
node benchmarks/physics-compare.mjs --engines=dark-star,rapier,rapier-simd --spatial=density --counts=500000 --workers=8,16 --warmup=3 --samples=6
```

[Grid optimization and Rapier SIMD comparison](./results-2026-11-28-rapier-simd.md)

### Native Rapier with SIMD and Rayon

The native runner uses Rapier 0.36.1 with `parallel` and `simd8`. It reads the same seeded positions and velocities as Dark Star, then advances the whole collision-and-response frame inside the Rust process. At the end of each run the comparison verifies the final checksum, visibility, and exact contact totals. JSON output also reports the native position submission, Rapier step, and contact collection times.

With Rust and a native linker available, build the release executable for the benchmark host. On Windows, use a shell with the MSVC build tools configured.

```powershell
$env:RUSTFLAGS = '-C target-cpu=native'
cargo build --locked --release --manifest-path benchmarks/native-rapier/Cargo.toml --target-dir benchmarks/.native-rapier-run/target
$env:ECS_NATIVE_RAPIER_BIN = (Resolve-Path benchmarks/.native-rapier-run/target/release/dark-star-native-rapier-benchmark.exe).Path
node benchmarks/physics-compare.mjs --engines=dark-star,rapier-native --spatial=density,combat --counts=1000,10000,50000,100000,200000 --workers=8,16 --warmup=6 --samples=12
node benchmarks/physics-compare.mjs --engines=dark-star,rapier-native --spatial=density --counts=500000,1000000 --workers=8,16 --warmup=4 --samples=8
node benchmarks/physics-compare.mjs --engines=dark-star,rapier-native --spatial=combat --counts=500000 --workers=8,16 --warmup=3 --samples=6
```

The comparison runs each engine on one thread, then gives Rapier a Rayon pool matching Dark Star's worker count plus its calling thread. The `--workers=8,16` example therefore compares 1, 9, and 17 available threads.

[Native Rapier benchmark results](./results-2026-11-28-native-rapier.md)

### Sleeping and wakeups

```sh
pnpm run benchmark --scenarios=grid-pairs --counts=200000,500000,1000000 --archetypes=2 --layouts=mixed --spatial=sleep,sleep-density,wake --awake=1,10 --modes=single,parallel --workers=8 --loops=raw --warmup=2 --samples=10
```

- `sleep` uses the fixed-volume moving scene's positions and starts with the selected percentage of bodies awake.
- `sleep-density` uses the fixed-density scene's positions and the same sleep and wake rules. At 200k it matches `sleep`.
- `wake` uses the fixed-volume combat scene and launches one body into a resting contact group across a slab boundary. The group connects touching fixtures. The benchmark uses a one-contact response and a prelinked group to exercise the wake path.

Motion and response queries exclude `Sleeping` archetypes. A persistent cell index keeps sleepers available to the collision search, which checks awake-awake and awake-sleeping pairs. A bound around each populated sleeper cell lets the search skip spans outside an awake body's reach. Workers emit wake contacts into per-slab lists without atomics. The calling thread applies the tag transitions between detection and response, and impacted bodies respond in that tick. Bodies with eight consecutive quiet ticks return to sleep with zero velocity. The linked group waits for all its awake members to meet that threshold. Sleeping render points are updated only when bodies sleep or wake, and remain in the same full-frame draw.

`--awake` is the starting percentage. The collision rules can wake more bodies as the run progresses, especially in the fixed-volume runs with many initial overlaps. JSON `activity` rows contain awake bodies at the start of each frame, wakes, new sleepers, wake-stage milliseconds, and settle-stage milliseconds in that order. This includes warmup frames, while reported tick percentiles use sampled frames. Per-frame grid times include bucketing and the span of slab packing. Cell keys are calculated during movement.

[Sleeping-body benchmark results](./results-2026-11-27-sleeping.md)

## Measurements

- Each case runs warmups before collecting samples. It reports p50, p95, p99, and throughput. For tick cases, throughput counts live entities per tick even when several passes visit each entity.
- World build, population and initialization, and the initial synchronization each have separate timings. Structural cases alternate paired operations and report each operation independently.
- Each case checks its entity count, affected data, and worker configuration outside the timed samples. Paired structural operations are replayed after sampling to check both states.
- The JSON reports sample timings, pool dispatch counts, allocation snapshots, and live tables and pages. Table buffer bytes include retained empty pages in matching archetypes. Runtime memory snapshots reflect the host process or browser heap and can vary with garbage collection.
- Worker speedup divides the matching single-thread median by the worker case median. Keep the other axes identical when comparing runs. Report the runtime, CPU, warmup count, and sample count alongside results.
