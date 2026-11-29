# Multi-hop relationship traversal

Measured November 27, 2026 on Windows x64, Node v24.7.0, Intel Core i7-14650HX with 24 logical CPUs. Both builds ran the same 36 cases with 10 warmups and 30 timed ticks per case. The figures are **p50 / p95 in milliseconds** for the full update tick. The benchmark checked the world state after sampling.

The optimized path traverses a single incoming relationship from a bound target. It discovers archetypes through the existing pair index, queues page ranges by depth, and skips expanding the last depth. The traversal reads live table metadata and allocates scratch space per iterator. Outgoing walks, joins, and queries with an unbound target use the general matcher.

## Two-hop traversal

Each tick traverses two hops from 2,048 independent roots and accumulates two selected columns from each matching leaf onto its root. The mixed layout also runs an independent update in the same tick. Topology is fixed during timing.

| Leaves | Layout | 1 thread before → after | 4 workers before → after | 8 workers before → after |
| ---: | --- | ---: | ---: | ---: |
| 10,000 | uniform | 10.331 / 12.023 → 5.933 / 6.702 | 4.511 / 5.920 → 3.059 / 6.090 | 5.186 / 6.929 → 3.381 / 5.128 |
| 10,000 | mixed | 9.974 / 11.324 → 5.764 / 6.288 | 4.697 / 5.903 → 3.094 / 3.858 | 5.408 / 7.439 → 3.895 / 7.506 |
| 100,000 | uniform | 44.305 / 46.643 → 6.024 / 7.082 | 18.576 / 19.327 → 2.963 / 3.858 | 18.837 / 19.899 → 3.641 / 7.419 |
| 100,000 | mixed | 44.545 / 46.819 → 6.403 / 7.856 | 19.243 / 19.902 → 3.392 / 4.714 | 19.403 / 22.688 → 4.483 / 8.328 |
| 1,000,000 | uniform | 348.138 / 361.589 → 8.251 / 9.300 | 151.770 / 158.085 → 3.787 / 6.199 | 151.991 / 161.100 → 4.069 / 7.213 |
| 1,000,000 | mixed | 353.163 / 362.138 → 11.353 / 12.136 | 151.678 / 153.826 → 5.006 / 6.520 | 153.003 / 161.161 → 5.415 / 25.300 |

At one million leaves the uniform median improved 42.2× on one thread and 40.1× with four workers. The mixed median improved 30.3× with four workers.

## One-hop control

The direct parent query exercises the existing whole-page path. In this sample, changes in median tick time were below 0.07 ms at up to 100,000 leaves and below 0.14 ms at one million leaves. The short cases show more variation at p95.

| Leaves | Layout | 1 thread before → after | 4 workers before → after | 8 workers before → after |
| ---: | --- | ---: | ---: | ---: |
| 10,000 | uniform | 0.067 / 0.171 → 0.061 / 0.210 | 0.158 / 0.257 → 0.132 / 0.274 | 0.133 / 0.207 → 0.153 / 0.332 |
| 10,000 | mixed | 0.041 / 0.074 → 0.039 / 0.193 | 0.124 / 0.253 → 0.113 / 0.333 | 0.148 / 0.331 → 0.155 / 0.344 |
| 100,000 | uniform | 0.258 / 0.303 → 0.265 / 0.510 | 0.263 / 0.417 → 0.263 / 0.503 | 0.216 / 0.881 → 0.220 / 0.947 |
| 100,000 | mixed | 0.314 / 0.325 → 0.334 / 0.436 | 0.373 / 0.552 → 0.432 / 0.657 | 0.306 / 0.582 → 0.371 / 0.807 |
| 1,000,000 | uniform | 2.050 / 2.577 → 1.916 / 2.230 | 1.086 / 1.309 → 1.171 / 1.594 | 0.871 / 1.128 → 0.956 / 1.508 |
| 1,000,000 | mixed | 3.945 / 4.909 → 3.830 / 4.833 | 2.214 / 2.804 → 2.276 / 2.447 | 1.949 / 2.268 → 1.933 / 2.286 |

## One-million-leaf repeat

The optimized build repeated the two-hop cases with 20 warmups and 100 timed ticks per case. Four workers finished the mixed workload in 4.185 ms p50 and 4.867 ms p95. Eight workers recorded a 25.300 ms p95 in the first mixed run and 5.486 ms in this repeat.

| Layout | 1 thread | 4 workers | 8 workers |
| --- | ---: | ---: | ---: |
| uniform | 8.469 / 9.526 | 3.682 / 4.250 | 3.517 / 4.296 |
| mixed | 11.881 / 13.424 | 4.185 / 4.867 | 4.606 / 5.486 |

```sh
node benchmarks/cli.mjs --scenarios=graph-pages,graph-roots --counts=10000,100000,1000000 --archetypes=32 --components=2 --layouts=uniform,mixed --workers=4,8 --modes=single,parallel --loops=raw --warmup=10 --samples=30
node benchmarks/cli.mjs --scenarios=graph-roots --counts=1000000 --archetypes=32 --components=2 --layouts=uniform,mixed --workers=4,8 --modes=single,parallel --loops=raw --warmup=20 --samples=100
```
