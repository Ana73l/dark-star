# ECS job queue for resource-backed collision work

Measured 27 November 2026 on Windows with an Intel Core i7-14650HX (24 logical CPUs). Node v24.7.0 includes CPU-side render extraction. Chromium 157.0.8103.39 also uploads and draws points in WebGL 2 and reads back one pixel.

Both modes use the same collider data, seeds, slab ranges, cell pruning, and response. They use eight workers, two base archetypes, mixed layouts, and raw iteration. Motion and response already use the ECS query queue in both modes. The experiment changes how the same registered pack and detect systems run. In queued mode, each worker claims tasks from the shared queue and the calling thread participates. Light work retains the local path.

Each pair was run twice, reversing the order of the modes on the second pass. Frame timings are in milliseconds and pool both sets of samples. Worker requests count one request per recipient, so a queue broadcast to eight workers counts as eight requests. The column counts system and queue requests together and excludes sync traffic. Stage means include warmup.

## Fixed density, all active

Each pass used 12 warmups and 25 measured ticks. At 1,000 bodies both modes execute locally.

| Bodies | Node p50 / p95 | Chromium p50 / p95 | Worker requests per tick |
| ---: | ---: | ---: | ---: |
| 1,000 | 0.43 / 0.63 -> 0.45 / 0.69 | 1.28 / 1.56 -> 1.35 / 1.58 | 0 -> 0 |
| 10,000 | 1.71 / 2.58 -> 1.64 / 2.40 | 2.68 / 3.43 -> 2.54 / 3.21 | 28 -> 24 |
| 50,000 | 5.36 / 5.83 -> 4.92 / 5.68 | 6.95 / 7.59 -> 6.43 / 7.15 | 45 -> 32 |
| 100,000 | 9.87 / 10.82 -> 8.92 / 9.83 | 12.14 / 13.20 -> 10.69 / 11.90 | 50 -> 32 |
| 200,000 | 18.09 / 19.93 -> 17.01 / 18.91 | 21.38 / 22.81 -> 20.02 / 20.82 | 61 -> 32 |

## Fixed density, mixed awake and sleeping

Each pass used two warmups and ten measured ticks. The awake percentage is set at spawn.

| Bodies | Initially awake | Node p50 / p95 | Chromium p50 / p95 | Worker requests per tick |
| ---: | ---: | ---: | ---: | ---: |
| 10,000 | 1% | 1.64 / 2.01 -> 1.60 / 2.16 | 2.51 / 2.84 -> 2.46 / 2.88 | 15.2 -> 15.2 |
| 10,000 | 10% | 3.58 / 4.83 -> 3.48 / 4.59 | 3.93 / 4.95 -> 3.79 / 4.71 | 28.0 -> 24.0 |
| 100,000 | 1% | 5.85 / 6.94 -> 5.28 / 6.26 | 6.04 / 7.39 -> 6.06 / 7.18 | 32.0 -> 24.0 |
| 100,000 | 10% | 13.99 / 17.86 -> 13.82 / 17.21 | 15.86 / 18.11 -> 14.41 / 17.04 | 49.3 -> 32.0 |

## Fixed-volume combat, all active

Each pass used three warmups and 12 measured ticks. The one-million-body scene examines an average of about 87 million candidate pairs per tick in each mode. Grid packing and search times include the gaps between scheduled jobs.

| Runtime | Bodies | Frame p50 / p95 | Mean packing ms | Mean search ms | Worker requests per tick |
| --- | ---: | ---: | ---: | ---: | ---: |
| Node | 500,000 | 121.78 / 132.85 -> 106.50 / 112.16 | 3.68 -> 3.53 | 111.76 -> 95.13 | 80 -> 32 |
| Node | 1,000,000 | 397.54 / 433.47 -> 335.26 / 353.99 | 9.74 -> 8.66 | 375.21 -> 313.54 | 80 -> 32 |
| Chromium | 500,000 | 133.21 / 145.67 -> 115.32 / 129.21 | 3.43 -> 3.09 | 118.47 -> 102.14 | 80 -> 32 |
| Chromium | 1,000,000 | 418.88 / 452.85 -> 351.34 / 372.26 | 9.04 -> 7.54 | 386.83 -> 320.01 | 80 -> 32 |

## Verification and scope

All 44 timed pairs matched on checksums, visible counts, candidate and contact counts, and sleep transitions. Separate density and wake runs passed on both runtimes. The ECS package build and all 371 workspace tests passed.

The measured effect includes both batching the worker requests and letting the calling thread claim slabs. The comparison leaves the existing jobs and their granularity in place. The experimental executor is opt-in through the grid-pairs benchmark.
