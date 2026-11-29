# Arena rerun after bulk spawn and shard cache changes

Measured November 27, 2026 on Windows x64 with an Intel Core i7-14650HX, 24 logical CPUs, and Intel UHD Graphics. The two runtimes were Chromium 157.0.8103.39 and Node v24.7.0. Each case used 32 archetypes, mixed layouts, 60 warmup ticks, and 240 measured ticks. Worker counts refer to pool workers alongside the main thread.

Each tick includes gameplay, a spatial-grid rebuild, collision detection and response, damage, lifetimes, culling, vertex extraction, and a deferred command commit. Chromium uploads and draws the visible actors to a 1280×720 offscreen WebGL 2 framebuffer, then reads back a pixel to complete the draw. Node runs CPU vertex extraction. The benchmark advances a fixed 60 Hz timestep and runs back to back. Timing cells report **p50 / p95 / p99 in milliseconds**. Late ticks exceeded the 16.67 ms budget.

## Chromium with WebGL 2

| Actors | Single thread | 4 workers | 8 workers | Late ticks, single / 4 / 8 |
| ---: | ---: | ---: | ---: | ---: |
| 200,000 | 40.85 / 43.32 / 44.72 | 14.67 / 15.48 / 16.43 | 11.86 / 13.03 / 13.29 | 240 / 0 / 0 |
| 500,000 | 115.07 / 122.63 / 124.60 | 38.24 / 41.07 / 42.83 | 30.16 / 32.28 / 33.09 | 240 / 240 / 240 |
| 1,000,000 | 258.24 / 277.00 / 302.15 | 78.51 / 83.19 / 84.75 | 63.51 / 69.00 / 71.89 | 240 / 240 / 240 |

## Node with CPU vertex extraction

| Actors | Single thread | 4 workers | 8 workers | Late ticks, single / 4 / 8 |
| ---: | ---: | ---: | ---: | ---: |
| 200,000 | 35.72 / 37.60 / 38.46 | 12.26 / 13.25 / 14.38 | 9.29 / 10.47 / 10.92 | 240 / 0 / 0 |
| 500,000 | 109.41 / 115.02 / 129.83 | 35.68 / 38.62 / 39.84 | 27.58 / 29.96 / 30.62 | 240 / 240 / 240 |
| 1,000,000 | 236.78 / 256.12 / 261.73 | 73.78 / 77.52 / 79.27 | 58.86 / 62.30 / 64.78 | 240 / 240 / 240 |

## Eight-worker comparison

Compared with the [original arena run](./results-2026-11-27-arena.md). Both reports use the same per-case workload and sampling settings. These are separate runs, so the differences include run-to-run variation.

| Runtime | Actors | Previous p50 / p95 | Rerun p50 / p95 | Rerun max | Late ticks, previous → rerun |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chromium | 200,000 | 11.52 / 13.20 | 11.86 / 13.03 | 14.38 | 0 → 0 |
| Chromium | 500,000 | 31.87 / 38.86 | 30.16 / 32.28 | 33.89 | 240 → 240 |
| Chromium | 1,000,000 | 94.21 / 105.57 | 63.51 / 69.00 | 72.39 | 240 → 240 |
| Node | 200,000 | 16.43 / 18.89 | 9.29 / 10.47 | 11.92 | 97 → 0 |
| Node | 500,000 | 28.28 / 30.49 | 27.58 / 29.96 | 32.18 | 240 → 240 |
| Node | 1,000,000 | 63.29 / 96.39 | 58.86 / 62.30 | 68.33 | 240 → 240 |

At 200,000 actors, every measured tick fit within 16.67 ms in both runtimes on four and eight workers. At 500,000 actors, eight workers gave p99s of 33.09 ms in Chromium and 30.62 ms in Node. At one million actors, every measured tick exceeded 16.67 ms in both runtimes and across all modes.

## Eight-worker stage timings

Means in milliseconds across warmup and measured ticks.

| Runtime | Actors | Grid rebuild | Vertex extraction | Draw and readback |
| --- | ---: | ---: | ---: | ---: |
| Chromium | 200,000 | 2.38 | 0.88 | 2.14 |
| Chromium | 500,000 | 6.61 | 2.57 | 3.67 |
| Chromium | 1,000,000 | 14.06 | 5.46 | 6.05 |
| Node | 200,000 | 2.31 | 1.01 | — |
| Node | 500,000 | 7.40 | 2.78 | — |
| Node | 1,000,000 | 14.91 | 5.83 | — |

All 18 cases passed their state checks. Final checksums, contact counts, visible counts, and replacement totals agreed across all modes and both runtimes at each population. Chromium verified framebuffer output. In the million-actor case, 249,994 actors were visible in the final frame, and the world applied 593,001 replacements over warmup and sampling.

```sh
pnpm run benchmark --runtime=chromium --scenarios=arena --counts=200000,500000,1000000 --archetypes=32 --layouts=mixed --modes=single,parallel --workers=4,8 --loops=raw --warmup=60 --samples=240
```

Use `--runtime=node` for the CPU extraction run.
