# Dark Star collision benchmark optimization and engine comparison

Measured 27-28 November 2026 on Windows with an Intel Core i7-14650HX and 24 logical CPUs. Node v24.7.0 includes CPU-side render extraction. Chromium 157.0.8103.39 also uploads and draws points through WebGL 2 and reads back one pixel.

Every frame keeps the same seeded bodies, dimensions, motion, response, and culling. The optimized grid uses a depth-only pair kernel and calculates normals when the selected contact needs response. Its two contact banks together save 24 bytes per body. Dense all-active grids can schedule one plane per slab. The accepted version checks the same candidate pairs and produces the same contacts as the baseline. A trial that clipped X windows further examined fewer pairs and took longer in the dense pilot.

## Dark Star before and after

Both versions use the same ECS queue and raw iteration. Each table reports full-frame p50 / p95 milliseconds. Eight-worker results isolate the benchmark changes. Sixteen-worker figures also include the effect of adding workers.

### Fixed density, all active

Eight warmup ticks and 20 measured ticks per case.

| Runtime | Bodies | Eight workers before -> after | Mean search before -> after |
| --- | ---: | ---: | ---: |
| Node | 1,000 | 0.62 / 0.82 -> 0.48 / 0.62 | 0.61 -> 0.31 |
| Node | 10,000 | 2.03 / 2.80 -> 1.45 / 2.09 | 1.17 -> 0.74 |
| Node | 100,000 | 8.72 / 9.49 -> 6.72 / 7.42 | 6.75 -> 3.92 |
| Node | 200,000 | 17.94 / 19.33 -> 13.09 / 13.69 | 13.32 -> 7.22 |
| Chromium | 1,000 | 1.34 / 1.51 -> 1.25 / 1.47 | 0.49 -> 0.28 |
| Chromium | 10,000 | 2.60 / 2.98 -> 2.05 / 2.56 | 1.02 -> 0.68 |
| Chromium | 100,000 | 10.50 / 11.63 -> 8.81 / 11.46 | 6.80 -> 3.86 |
| Chromium | 200,000 | 19.64 / 20.13 -> 15.61 / 16.86 | 12.84 -> 7.29 |

### Fixed-volume combat

Four warmup ticks and 12 measured ticks per case. In this table p95 is the largest sample. The million-body case examines roughly 87 million candidates and finds about 18.7 million exact pairs per tick.

| Runtime | Bodies | Eight workers before -> after | Sixteen workers after | Mean search, eight workers before -> after |
| --- | ---: | ---: | ---: | ---: |
| Node | 100,000 | 10.51 / 12.19 -> 7.94 / 9.76 | 8.41 / 10.77 | 8.27 -> 4.92 |
| Node | 500,000 | 100.89 / 112.91 -> 71.09 / 73.72 | 59.13 / 66.92 | 91.87 -> 54.44 |
| Node | 1,000,000 | 309.27 / 315.98 -> 266.27 / 278.83 | 177.79 / 202.20 | 287.29 -> 205.87 |
| Chromium | 100,000 | 13.52 / 13.81 -> 10.10 / 13.55 | 9.26 / 12.52 | 8.15 -> 4.69 |
| Chromium | 500,000 | 106.45 / 112.27 -> 92.10 / 103.03 | 74.96 / 87.13 | 93.19 -> 60.42 |
| Chromium | 1,000,000 | 331.30 / 345.94 -> 282.35 / 306.54 | 188.89 / 221.39 | 301.34 -> 208.65 |

### Scaling fixed density to one million bodies

Six warmups and 12 measured ticks per case. The scene grows with the population.

| Runtime | Bodies | Eight workers | Sixteen workers |
| --- | ---: | ---: | ---: |
| Node | 500,000 | 35.56 / 39.08 | 27.88 / 30.07 |
| Node | 1,000,000 | 78.35 / 83.56 | 58.98 / 60.86 |
| Chromium | 500,000 | 38.35 / 41.00 | 29.78 / 30.63 |
| Chromium | 1,000,000 | 81.82 / 84.29 | 62.05 / 64.75 |

### Fixed density, mixed awake and sleeping

Four warmup ticks and 12 measured ticks per case. The awake percentage is set at spawn.

| Runtime | Bodies | Initially awake | Eight workers before -> after | Mean search before -> after |
| --- | ---: | ---: | ---: | ---: |
| Node | 10,000 | 1% | 1.85 / 3.86 -> 1.83 / 3.99 | 0.82 -> 0.83 |
| Node | 10,000 | 10% | 2.98 / 5.06 -> 3.28 / 3.90 | 1.37 -> 1.15 |
| Node | 100,000 | 1% | 5.39 / 6.17 -> 5.22 / 7.14 | 1.95 -> 1.76 |
| Node | 100,000 | 10% | 12.18 / 15.66 -> 12.13 / 13.86 | 6.51 -> 5.44 |
| Chromium | 10,000 | 1% | 2.85 / 5.05 -> 2.70 / 4.50 | 0.80 -> 0.67 |
| Chromium | 10,000 | 10% | 3.79 / 4.48 -> 3.37 / 3.88 | 1.10 -> 0.95 |
| Chromium | 100,000 | 1% | 6.90 / 8.75 -> 6.31 / 7.43 | 2.00 -> 1.60 |
| Chromium | 100,000 | 10% | 16.08 / 20.00 -> 12.95 / 15.23 | 7.31 -> 5.02 |

## Matched end-to-end Node frames

All three modes use the same spheres and axis-aligned boxes, motion, velocity response to the deepest contact, and CPU culling. Each library builds and updates its own spatial data. The adapters pay for updating the library and collecting its pairs. Cannon-es 0.20.0 uses its AABB sweep-and-prune broad phase with its sparse collision matrix to support 50,000 bodies. Rapier 3D 0.19.3 uses its WASM sensor intersection pipeline. Both feed the same contact reduction and response. Setup is outside the tick timings. [Cannon-es sweep-and-prune API](https://pmndrs.github.io/cannon-es/docs/classes/SAPBroadphase.html) [Rapier collision pipeline](https://www.rapier.rs/docs/user_guides/javascript/advanced_collision_detection_js/)

These results apply to this translational contact simulation. General rigid-body workloads include angular motion, iterative contact solving, stacking, constraints, and joints. Those need their own equivalent benchmark.

### All three engines

Each case used 6 warmups and 12 measured ticks. Times are p50 / p95 milliseconds per tick.

| Scene | Bodies | Dark Star 1 thread | Dark Star 8 workers | Cannon-es | Rapier 3D | Exact pairs per tick |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| density | 1,000 | 0.68 / 1.02 | 0.37 / 0.39 | 3.06 / 3.64 | 1.49 / 2.00 | 1,163 |
| density | 10,000 | 3.36 / 4.02 | 1.63 / 2.56 | 140.96 / 192.16 | 22.41 / 26.65 | 12,505 |
| density | 50,000 | 22.03 / 33.44 | 6.46 / 10.04 | 5958.57 / 6564.25 | 106.01 / 146.01 | 64,155 |
| combat | 1,000 | 0.23 / 0.26 | 0.32 / 0.35 | 2.45 / 3.10 | 1.16 / 1.51 | 706 |
| combat | 10,000 | 3.27 / 3.52 | 1.61 / 1.87 | 223.07 / 304.35 | 29.16 / 37.59 | 12,006 |
| combat | 50,000 | 19.15 / 25.08 | 6.16 / 6.53 | 4478.10 / 4827.25 | 147.31 / 173.13 | 41,294 |

### Larger runs against Rapier

Each case used 4 warmups and 10 measured ticks. Times are p50 / p95 milliseconds per tick.

| Scene | Bodies | Dark Star 1 thread | Dark Star 8 workers | Dark Star 16 workers | Rapier 3D | Exact pairs per tick |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| density | 100,000 | 36.03 / 38.79 | 8.17 / 9.65 | 8.93 / 11.68 | 319.21 / 344.65 | 131,970 |
| density | 200,000 | 110.52 / 119.67 | 24.39 / 30.29 | 20.00 / 23.28 | 817.21 / 973.77 | 265,823 |
| density | 500,000 | 326.87 / 340.02 | 57.27 / 63.23 | 43.47 / 48.43 | 2673.05 / 2863.81 | 667,700 |
| combat | 100,000 | 53.34 / 65.87 | 12.33 / 14.96 | 9.73 / 11.16 | 547.65 / 637.84 | 178,996 |
| combat | 200,000 | 168.60 / 183.43 | 29.81 / 35.92 | 21.14 / 24.43 | 3058.42 / 3509.54 | 736,646 |
| combat | 500,000 | 681.54 / 707.36 | 91.45 / 103.74 | 73.19 / 82.36 | 24060.59 / 32716.03 | 4,687,343 |

## Verification

All 28 Dark Star before/after configurations matched on candidates, exact pairs, checksums, visibility, and sleep transitions. All 12 matched engine workloads agreed on checksum, contacts, visibility, and total exact pairs. Separate exhaustive tests covered cross-plane contacts and sleeping buckets, and compared 262,144 shape-depth calculations against the geometry routine. All 371 workspace tests passed.
