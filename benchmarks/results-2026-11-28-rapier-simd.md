# Dark Star collision optimization and Rapier SIMD

Measured 28 November 2026 on Windows with an Intel(R) Core(TM) i7-14650HX and 24 logical CPUs. Internal runs used Node v24.7.0 and Chromium 157.0.8103.39. Chromium times include the WebGL point draw and a pixel readback.

The pair loop tests Z separation before loading X and Y. Awake-only response reads contact coordinates from the packed grid. Motion and response also cache the typed array column references outside their row loops. The optimized version keeps the same scenes, candidate counts, contact rules, and draw. An extra plane-bound test reduced candidate counts by about 5% in the dense pilot while leaving search time roughly level. Caching slab indices produced mixed timings. Both trials were removed.

## Dark Star before and after

Times are median and p95 milliseconds per complete tick. Both versions of each comparison use eight workers and the existing queued executor. Ten measured ticks make p95 the largest sample in those cases.

### Fixed density, all awake

Each case used eight warmup ticks and 16 measured ticks.

| Bodies | Node p50 / p95 before -> after | Chromium p50 / p95 before -> after |
| ---: | ---: | ---: |
| 10,000 | 2.16 / 3.97 -> 1.92 / 2.45 | 2.24 / 3.55 -> 2.24 / 4.11 |
| 100,000 | 6.59 / 6.89 -> 7.68 / 8.42 | 9.00 / 11.16 -> 8.18 / 12.79 |
| 200,000 | 13.13 / 15.40 -> 11.78 / 13.12 | 15.81 / 17.76 -> 14.41 / 19.07 |
| 1,000,000 | 74.02 / 75.79 -> 72.89 / 83.57 | 81.98 / 86.99 -> 72.04 / 76.12 |

### Fixed-volume combat, all awake

Each case used four warmup ticks and ten measured ticks.

| Bodies | Node p50 / p95 before -> after | Chromium p50 / p95 before -> after |
| ---: | ---: | ---: |
| 100,000 | 7.68 / 10.47 -> 7.65 / 10.02 | 10.34 / 11.98 -> 10.12 / 11.95 |
| 500,000 | 71.78 / 73.57 -> 65.72 / 67.89 | 77.80 / 88.96 -> 72.69 / 76.23 |
| 1,000,000 | 219.16 / 225.34 -> 203.15 / 214.54 | 235.84 / 241.02 -> 215.67 / 228.22 |

### Fixed density, mixed awake and sleeping

Each case used three warmup ticks and ten measured ticks. The awake percentage is set at spawn.

| Bodies | Initially awake | Node p50 / p95 before -> after | Chromium p50 / p95 before -> after |
| ---: | ---: | ---: | ---: |
| 10,000 | 1% | 1.87 / 2.73 -> 1.74 / 2.45 | 2.55 / 3.86 -> 2.73 / 3.09 |
| 10,000 | 10% | 3.00 / 4.24 -> 3.35 / 4.15 | 3.64 / 4.35 -> 3.80 / 4.35 |
| 100,000 | 1% | 5.08 / 7.25 -> 5.30 / 7.41 | 6.07 / 9.81 -> 8.15 / 8.61 |
| 100,000 | 10% | 12.50 / 19.07 -> 12.50 / 16.37 | 13.89 / 16.06 -> 14.88 / 17.43 |

### One million bodies with sixteen workers

Each row uses the same scene, warmup, and sample count as its eight-worker comparison above.

| Scene | Node p50 / p95 | Chromium p50 / p95 |
| --- | ---: | ---: |
| density | 55.12 / 58.34 | 58.01 / 61.85 |
| combat | 156.64 / 166.88 | 171.67 / 182.12 |

## Node comparison with Rapier 0.21.0

Both Rapier packages run on one thread. The standard and SIMD packages use the same adapter. It submits positions to the WASM sensor pipeline and collects intersections for the shared deepest-contact response. All modes include the same movement, contact response, and CPU culling. The whole-frame comparison therefore includes API and result-collection costs. This workload uses spheres and axis-aligned boxes and a translational response. Full rigid-body simulation also involves rotation, stacking, and constraints. [Rapier SIMD package](https://www.npmjs.com/package/%40dimforge/rapier3d-simd-compat?activeTab=versions) [Rapier collision pipeline](https://www.rapier.rs/docs/user_guides/javascript/advanced_collision_detection_js/)

The 1,000- through 200,000-body cases use four warmups and eight measured ticks. The 500,000-body case uses three warmups and six measured ticks. These short samples make p95 the largest observed sample.

| Scene | Bodies | Dark Star 1 thread | Dark Star 8 workers | Dark Star 16 workers | Rapier standard | Rapier SIMD | Exact pairs per tick |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| density | 1,000 | 0.50 / 1.32 | 0.47 / 0.75 | 0.43 / 0.52 | 2.09 / 2.56 | 2.26 / 2.56 | 1,195 |
| density | 10,000 | 4.08 / 4.36 | 2.73 / 2.88 | 2.51 / 6.56 | 21.86 / 22.91 | 22.48 / 23.41 | 12,894 |
| density | 50,000 | 17.15 / 17.55 | 5.26 / 6.71 | 5.08 / 6.04 | 162.67 / 197.88 | 140.13 / 163.35 | 65,979 |
| density | 100,000 | 33.70 / 35.70 | 8.89 / 12.15 | 9.71 / 12.19 | 531.46 / 574.72 | 517.35 / 662.80 | 133,210 |
| density | 200,000 | 95.97 / 106.32 | 21.27 / 22.68 | 16.89 / 21.80 | 1352.92 / 1487.41 | 1317.43 / 1421.43 | 268,160 |
| combat | 1,000 | 0.33 / 0.86 | 0.47 / 0.50 | 0.49 / 0.55 | 2.54 / 2.80 | 2.53 / 2.78 | 822 |
| combat | 10,000 | 3.75 / 4.67 | 2.63 / 3.13 | 3.30 / 6.98 | 31.90 / 34.46 | 29.84 / 33.93 | 13,081 |
| combat | 50,000 | 19.52 / 25.90 | 5.99 / 6.56 | 6.73 / 8.43 | 192.32 / 208.43 | 170.12 / 182.37 | 43,824 |
| combat | 100,000 | 52.58 / 59.41 | 12.09 / 14.65 | 9.86 / 12.08 | 835.83 / 902.34 | 759.30 / 929.71 | 181,756 |
| combat | 200,000 | 149.27 / 154.88 | 26.72 / 29.45 | 25.62 / 29.01 | 4740.32 / 4919.91 | 4952.42 / 6147.74 | 746,560 |
| density | 500,000 | 182.24 / 189.62 | 39.24 / 47.60 | 41.60 / 47.00 | 4029.37 / 4329.11 | 3997.86 / 4243.88 | 683,588 |

## Verification

The 22 before-and-after rows matched on candidates, exact pairs, checksums, visibility, and sleep transitions. All 11 cross-engine cases matched on checksums, contacts, visibility, and exact pairs. The workspace suite passed all 371 tests. The focused geometry, cross-slab, and wake cases passed.
