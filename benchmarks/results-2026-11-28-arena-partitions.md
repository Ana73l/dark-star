# Packed arena grid and worker render extraction

Measured 28 November 2026 on Windows with an Intel Core i7-14650HX (24 logical cores), Node 24.7.0, and Chromium 157.0.8103.39. Chromium ran offscreen WebGL 2 through ANGLE on Intel UHD Graphics (Direct3D 11). Each case used 32 mixed archetypes, 30 warmup ticks, and 120 measured ticks. The baseline and optimized runs used the same settings and were measured in successive passes.

The arena ticks steering, movement, circle collision detection and response, damage, expiry, and bulk respawn. All actors are simulated. Roughly a quarter pass the render viewport. Node includes CPU vertex extraction. Chromium also uploads and draws the visible points in one draw call, then reads one pixel to wait for completion. Timings include the structural commit.

## Complete frame timings

Cells report median / p95 milliseconds. The last column counts measured frames that took longer than the 60 Hz budget of 16.67 ms, out of 120.

| Runtime | Entities | Workers | Linked grid and main-thread extraction | Packed grid and worker extraction | Median reduction | Over budget before → after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Node | 200,000 | 8 | 10.50 / 11.94 | 5.37 / 6.45 | 48.83% | 0 → 0 |
| Node | 200,000 | 16 | 12.97 / 15.19 | 5.32 / 7.42 | 58.96% | 1 → 0 |
| Node | 500,000 | 8 | 41.37 / 47.08 | 23.30 / 25.69 | 43.66% | 120 → 120 |
| Node | 500,000 | 16 | 36.30 / 39.75 | 20.44 / 22.83 | 43.69% | 120 → 119 |
| Node | 1,000,000 | 8 | 86.94 / 94.29 | 51.22 / 57.80 | 41.09% | 120 → 120 |
| Node | 1,000,000 | 16 | 73.36 / 85.91 | 43.28 / 49.51 | 41.01% | 120 → 120 |
| Chromium | 200,000 | 8 | 12.18 / 16.49 | 8.32 / 9.20 | 31.72% | 5 → 0 |
| Chromium | 200,000 | 16 | 16.45 / 21.38 | 13.84 / 17.00 | 15.88% | 57 → 7 |
| Chromium | 500,000 | 8 | 45.24 / 50.39 | 28.29 / 32.32 | 37.47% | 120 → 120 |
| Chromium | 500,000 | 16 | 39.97 / 46.38 | 27.83 / 33.38 | 30.38% | 120 → 120 |
| Chromium | 1,000,000 | 8 | 94.48 / 104.83 | 58.31 / 63.14 | 38.28% | 120 → 120 |
| Chromium | 1,000,000 | 16 | 78.69 / 88.13 | 51.97 / 60.77 | 33.96% | 120 → 120 |

Both runtimes completed every measured 200,000-entity frame within budget with eight workers. With 16 workers, the 1M median fell by 41.0% in Node and 34.0% in Chromium. At 1M the optimized Chromium p95 was 60.77 ms, about 3.65 times the 60 Hz budget.

## Where time went at 1M with 16 workers

These are per-tick means in milliseconds and include warmup. New grid timing adds the main-thread grouping pass and the span from the first packing job starting to the last finishing. The position snapshot moved into the movement system. Extraction timing adds the worker job span and the main-thread copy into the upload buffer.

| Stage | Node before → after | Chromium before → after |
| --- | ---: | ---: |
| Grid grouping and packing | 22.38 → 9.51 | 22.10 → 10.65 |
| Render culling, extraction, and copy | 8.50 → 1.41 | 8.95 → 1.90 |
| WebGL upload, draw, and readback | — | 6.45 → 7.55 |

- Node spent 6.49 ms on serial band grouping, 3.02 ms on packing, and 0.81 ms copying visible vertices on the main thread.
- Chromium spent 7.55 ms on serial band grouping, 3.10 ms on packing, and 1.32 ms copying visible vertices on the main thread.

The packed resource trades memory for locality and disjoint writes. Its backing buffer at 1M bodies and 16 workers grew from 13.4 MiB to 43.9 MiB, including 11.4 MiB of shared vertex staging. The renderer still uses its own upload array.

## Verification

Every before/after pair matched the final state checksum, final count of actors with a contact, last visible count, and total respawns. These values also matched across worker counts and runtimes. Single and parallel runs with 10,003 actors over five archetypes matched on both runtimes. The draw order within each archetype follows the stable slot order after optimization.

| Entities | State checksum | Actors with a contact | Visible actors | Respawns over 150 ticks |
| ---: | ---: | ---: | ---: | ---: |
| 200,000 | 2045095620 | 12,856 | 49,998 | 58,950 |
| 500,000 | 1414614530 | 54,388 | 124,990 | 147,485 |
| 1,000,000 | -1867901992 | 112,895 | 249,983 | 294,795 |

To repeat the optimized run, select the runtime and run the same sample configuration.

```sh
pnpm run benchmark --runtime=chromium --scenarios=arena --counts=200000,500000,1000000 --archetypes=32 --layouts=mixed --workers=8,16 --modes=parallel --loops=raw --warmup=30 --samples=120
```
