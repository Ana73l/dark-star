# Grid scheduling and collision candidate pruning

Measured 27 November 2026 on Windows with an Intel Core i7-14650HX (24 logical CPUs). Node v24.7.0 runs the simulation and CPU render extraction. Chromium 157.0.8103.39 also uploads and draws points in WebGL 2 and reads back one pixel. All runs used two base archetypes, mixed layouts and raw iteration. Parallel mode uses eight ECS workers plus the calling thread.

Each frame includes movement, grid construction, collision search, response, culling, and rendering where applicable. Sleeping scenes also include sleep and wake transitions. Times are milliseconds. Worker calls count ordinary worker system requests per measured tick. Motion and response can separately use the ECS job queue. Pair counts and stage averages include warmups.

## Fixed density, all bodies awake

Each case used 12 warmups and 25 measured ticks. The scene expands as bodies are added to maintain density. These cases use unsorted cell spans and examine the same candidate pairs as before. The 1,000-body case makes no worker requests during measured ticks, including job queue requests.

| Bodies | Node, one thread p50 / p95 | Node, eight workers p50 / p95 | Chromium, one thread p50 / p95 | Chromium, eight workers p50 / p95 | Worker calls on either runtime |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 0.46 / 0.80 -> 0.41 / 0.75 | 0.66 / 1.57 -> 0.45 / 0.55 | 1.47 / 1.80 -> 1.34 / 1.49 | 1.46 / 1.81 -> 1.29 / 1.47 | 12.0 -> 0.0 |
| 10,000 | 4.71 / 5.09 -> 4.18 / 4.47 | 1.75 / 2.42 -> 1.69 / 2.04 | 5.74 / 6.39 -> 5.70 / 6.34 | 3.59 / 9.39 -> 2.53 / 2.75 | 24.0 -> 12.0 |
| 50,000 | 21.21 / 22.72 -> 21.47 / 22.98 | 5.11 / 5.98 -> 4.99 / 5.22 | 24.52 / 25.81 -> 24.96 / 26.35 | 8.64 / 11.52 -> 6.83 / 7.49 | 42.0 -> 29.0 |
| 100,000 | 56.54 / 74.77 -> 43.79 / 45.63 | 11.33 / 12.14 -> 9.46 / 10.11 | 56.40 / 71.84 -> 48.74 / 50.83 | 14.90 / 15.96 -> 11.77 / 12.66 | 52.0 -> 34.0 |
| 200,000 | 122.16 / 137.27 -> 90.97 / 94.58 | 22.92 / 24.06 -> 17.77 / 18.69 | 130.23 / 150.81 -> 99.35 / 109.83 | 21.86 / 27.15 -> 20.43 / 21.40 | 64.0 -> 45.0 |

## Fixed density, mixed awake and sleeping

Each case used two warmups and ten measured ticks. The awake percentage is set at spawn. The last column counts candidate pairs skipped before inspecting individual sleepers. With ten measured ticks, p95 is the largest sample. Timings varied across modes and runtimes in this scene.

| Bodies | Initially awake | Node, one thread p50 / p95 | Node, eight workers p50 / p95 | Chromium, one thread p50 / p95 | Chromium, eight workers p50 / p95 | Worker calls on either runtime | Pairs skipped per frame |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10,000 | 1% | 1.19 / 1.69 -> 1.17 / 1.40 | 1.56 / 2.05 -> 1.46 / 1.70 | 1.90 / 2.06 -> 2.09 / 2.65 | 2.40 / 4.14 -> 2.58 / 4.73 | 24.0 -> 0.0 | 97 |
| 10,000 | 10% | 3.95 / 6.31 -> 3.58 / 4.19 | 3.75 / 4.80 -> 3.12 / 4.02 | 4.74 / 5.73 -> 5.08 / 7.73 | 3.58 / 6.38 -> 3.90 / 5.79 | 24.0 -> 12.0 | 377 |
| 100,000 | 1% | 6.59 / 10.15 -> 7.91 / 10.67 | 5.11 / 7.12 -> 5.66 / 6.09 | 8.41 / 12.27 -> 8.61 / 12.88 | 6.10 / 8.19 -> 6.27 / 7.72 | 52.0 -> 16.0 | 1,219 |
| 100,000 | 10% | 44.52 / 54.78 -> 40.81 / 52.26 | 13.76 / 15.51 -> 13.43 / 19.55 | 42.66 / 54.72 -> 47.62 / 58.51 | 15.18 / 16.78 -> 15.42 / 19.02 | 52.0 -> 33.3 | 3,813 |

## Combat, all bodies awake

The volume stays fixed as bodies are added. Each case used eight workers, three warmups, and eight measured ticks. Detection keeps individual slab jobs at this load. With eight measured ticks, p95 is the largest sample.

| Runtime | Bodies | Frame p50 / p95 | Mean search ms | Candidate pairs examined per frame | Pairs skipped | Worker calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Node | 500,000 | 129.29 / 138.15 -> 116.18 / 122.50 | 120.97 -> 108.17 | 32,814,053 -> 22,328,618 | 32.0% | 64.0 -> 64.0 |
| Node | 1,000,000 | 527.57 / 548.81 -> 385.50 / 407.19 | 482.51 -> 365.38 | 131,435,431 -> 88,743,449 | 32.5% | 64.0 -> 64.0 |
| Chromium | 500,000 | 139.11 / 152.15 -> 130.17 / 137.47 | 124.43 -> 114.88 | 32,814,053 -> 22,328,618 | 32.0% | 64.0 -> 64.0 |
| Chromium | 1,000,000 | 520.32 / 562.55 -> 404.00 / 427.48 | 469.47 -> 376.36 | 131,435,431 -> 88,743,449 | 32.5% | 64.0 -> 64.0 |

## Verification

All 40 before/after cases produced the same final state checksum, contact and overlap counts, visible-body count, and sleep and wake counts. In each case, pairs examined plus pairs skipped matched the original candidate count. A separate 192-body boundary fixture matched exhaustive contact search for both awake-only and mixed scenes, including contacts across slab boundaries. The workspace test suite passed all 369 tests.

The sorter uses an average of more than one awake body per grid cell as its gate. Highly uneven scenes can have costly local spans while staying below that global threshold. Sleep-cell bounds use 28 extra bytes per grid cell and may become looser as sleepers leave. Each cell resets its bounds when it empties and is populated again.
