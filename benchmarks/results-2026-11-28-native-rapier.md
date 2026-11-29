# Dark Star and native Rapier with SIMD and Rayon

Measured 28 November 2026 on Windows with an Intel(R) Core(TM) i7-14650HX and 24 logical CPUs. Dark Star ran on Node v24.7.0. Native Rapier 0.36.1 was compiled with Rust 1.100.1, the release profile, and the `parallel` and `simd8` features. The native target enabled AVX2 and used Rayon 1.12.0. [Rapier performance configuration](https://github.com/dimforge/rapier#performance)

Both engines use the same seeded spheres and axis-aligned boxes, movement, deepest-contact response, and CPU vertex extraction. Rapier detects intersections in a single native sensor world. Its Rust runner walks the native intersection graph, applies the shared contact rules, and completes the frame in the same process. Process startup, fixture transfer, and setup sit outside the timings. The workload measures translational collision and response. Sensor intersections bypass the Rapier rigid-body contact solver, where eight-lane SIMD can also be used. Fixed density grows the scene volume with body count. Dense combat caps the scene volume starting at the 50,000-body case, so adding bodies after that increases overlap density.

Thread counts include the Dark Star calling thread and its worker pool. Native Rapier uses a Rayon pool of the corresponding size for its physics step and for independent movement and response loops. The report uses median / p95 milliseconds per tick. Each group has fewer than 20 measured ticks, so p95 is the largest sample. The vertex extraction ran on the CPU in both cases.

## Matched full-frame results

### 1,000 to 200,000 bodies

Each case used 6 warmups and 12 measured ticks.

| Scene | Bodies | Dark Star 1 | Rapier 1 | Dark Star 9 | Rapier 9 | Dark Star 17 | Rapier 17 | Mean exact pairs per tick |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| density | 1,000 | 0.50 / 0.58 | 0.89 / 0.96 | 0.39 / 0.64 | 0.51 / 0.63 | 0.35 / 0.39 | 0.70 / 0.79 | 1,163 |
| density | 10,000 | 3.04 / 3.27 | 12.37 / 13.71 | 1.73 / 2.72 | 4.76 / 5.21 | 2.20 / 3.54 | 4.37 / 5.61 | 12,505 |
| density | 50,000 | 16.04 / 16.97 | 85.75 / 88.25 | 4.71 / 5.47 | 30.93 / 35.42 | 5.06 / 6.65 | 28.12 / 32.34 | 64,155 |
| density | 100,000 | 43.29 / 49.90 | 224.59 / 281.75 | 11.24 / 13.40 | 71.63 / 91.79 | 9.07 / 10.22 | 66.31 / 81.88 | 129,481 |
| density | 200,000 | 95.77 / 109.97 | 528.74 / 849.89 | 21.07 / 24.64 | 180.91 / 215.57 | 17.18 / 19.29 | 167.70 / 202.45 | 261,136 |
| combat | 1,000 | 0.23 / 0.23 | 0.79 / 0.85 | 0.26 / 0.29 | 0.44 / 0.61 | 0.28 / 0.57 | 0.57 / 0.73 | 706 |
| combat | 10,000 | 3.31 / 3.92 | 17.63 / 18.53 | 1.57 / 2.63 | 6.04 / 7.37 | 2.03 / 5.10 | 5.52 / 6.90 | 12,006 |
| combat | 50,000 | 14.04 / 14.80 | 77.83 / 87.03 | 4.27 / 6.16 | 27.47 / 31.20 | 5.10 / 7.30 | 25.62 / 28.57 | 41,294 |
| combat | 100,000 | 37.38 / 38.96 | 496.83 / 768.99 | 8.06 / 12.72 | 163.60 / 241.13 | 9.18 / 12.56 | 146.84 / 204.57 | 173,890 |
| combat | 200,000 | 144.85 / 175.08 | 3098.23 / 3305.84 | 25.91 / 31.51 | 1855.15 / 1991.49 | 20.38 / 23.11 | 1409.96 / 1790.34 | 718,916 |

### 500,000 and one million bodies at fixed density

Each case used 4 warmups and 8 measured ticks.

| Scene | Bodies | Dark Star 1 | Rapier 1 | Dark Star 9 | Rapier 9 | Dark Star 17 | Rapier 17 | Mean exact pairs per tick |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| density | 500,000 | 178.67 / 194.45 | 2034.86 / 2271.47 | 47.15 / 54.07 | 946.69 / 1090.08 | 37.50 / 40.44 | 876.42 / 1074.88 | 673,797 |
| density | 1,000,000 | 573.38 / 674.33 | 4457.46 / 5160.66 | 105.19 / 134.10 | 1957.87 / 2329.89 | 81.65 / 84.62 | 1841.68 / 2205.96 | 1,351,961 |

### 500,000 bodies in dense combat

Each case used 3 warmups and 6 measured ticks.

| Scene | Bodies | Dark Star 1 | Rapier 1 | Dark Star 9 | Rapier 9 | Dark Star 17 | Rapier 17 | Mean exact pairs per tick |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| combat | 500,000 | 514.17 / 573.02 | 31615.96 / 34467.38 | 89.66 / 91.33 | 19165.65 / 19665.25 | 63.85 / 69.59 | 17880.11 / 19333.57 | 4,833,136 |

## Where native Rapier spent time

These averages include the warmup ticks. The step includes the native world update and its sensor broad and narrow phases. Contact collection includes reducing exact overlaps to the deepest contact per body.

| Scene | Bodies | Rayon threads | Position submission ms | World step ms | Contact collection ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| density | 200,000 | 1 | 2.68 | 513.37 | 13.95 |
| density | 200,000 | 9 | 2.46 | 169.75 | 12.38 |
| density | 200,000 | 17 | 2.42 | 158.78 | 12.30 |
| combat | 200,000 | 1 | 3.18 | 2625.36 | 48.23 |
| combat | 200,000 | 9 | 4.07 | 1505.71 | 57.37 |
| combat | 200,000 | 17 | 3.87 | 1289.23 | 49.08 |
| density | 500,000 | 1 | 7.57 | 1715.11 | 58.71 |
| density | 500,000 | 9 | 8.36 | 735.40 | 63.60 |
| density | 500,000 | 17 | 7.75 | 693.84 | 63.68 |
| density | 1,000,000 | 1 | 16.02 | 3795.90 | 138.22 |
| density | 1,000,000 | 9 | 18.24 | 1699.00 | 146.82 |
| density | 1,000,000 | 17 | 27.13 | 1536.55 | 152.79 |
| combat | 500,000 | 1 | 7.49 | 23153.30 | 311.12 |
| combat | 500,000 | 9 | 6.41 | 13693.19 | 234.71 |
| combat | 500,000 | 17 | 6.24 | 13032.52 | 238.97 |

## Verification

All 13 workloads matched across all six configurations on final state checksums, final contacts, visibility, and exact collision pair counts. The workspace test suite passed all 371 tests and the Chromium benchmark smoke run passed.
