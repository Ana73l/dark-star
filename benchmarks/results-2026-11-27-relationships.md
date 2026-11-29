# Parallel relationship queries

Measured November 27, 2026 on Windows x64, Node v24.7.0, Intel Core i7-14650HX with 24 logical CPUs. Each case ran 10 warmups and 30 timed ticks. The parallel runs configured four or eight pool workers in addition to the main thread.

All cases used raw batches and 32 configured component shapes. The tables report p50 / p95 in milliseconds for the complete tick, including query binding, traversal, worker dispatch, and writes. The topology was fixed during sampling. After sampling the benchmark verified each expected update, including that the unrelated parent's leaves were untouched by the graph writer.

- `graph-pages` binds one parent and integrates positions from velocities in its children. The world also contains a second parent with roughly one eighth as many children.
- `graph-roots` batches 2,048 independent roots. For each root it traverses two hops, reads its leaves, and accumulates component fields onto the root row.
- The mixed layout adds cold data and an independent write system in the same tick. Buffer MiB covers leaf table buffers, including the second parent's leaves in `graph-pages`.

| Scenario | Leaves processed | Motion columns | Layout | 1 thread p50 / p95 | 4 workers p50 / p95 | 8 workers p50 / p95 | Leaf buffers MiB |
| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| graph-pages | 10,000 | 2 | uniform | 0.067 / 0.113 | 0.119 / 0.294 | 0.131 / 0.262 | 0.5 |
| graph-pages | 10,000 | 2 | mixed | 0.041 / 0.052 | 0.129 / 0.251 | 0.156 / 0.252 | 0.7 |
| graph-roots | 10,000 | 2 | uniform | 10.504 / 12.151 | 4.711 / 6.368 | 5.241 / 7.246 | 32.0 |
| graph-roots | 10,000 | 2 | mixed | 10.481 / 11.079 | 4.828 / 6.415 | 5.320 / 6.900 | 32.0 |
| graph-pages | 100,000 | 2 | uniform | 0.252 / 0.302 | 0.250 / 0.390 | 0.237 / 0.895 | 2.8 |
| graph-pages | 100,000 | 2 | mixed | 0.311 / 0.319 | 0.359 / 0.560 | 0.301 / 0.920 | 4.6 |
| graph-roots | 100,000 | 2 | uniform | 43.858 / 45.772 | 19.332 / 21.197 | 19.156 / 19.729 | 32.0 |
| graph-roots | 100,000 | 2 | mixed | 45.412 / 48.513 | 19.274 / 20.909 | 19.994 / 22.487 | 32.0 |
| graph-pages | 1,000,000 | 2 | uniform | 1.949 / 2.813 | 1.147 / 1.319 | 0.913 / 2.433 | 26.4 |
| graph-pages | 1,000,000 | 2 | mixed | 4.081 / 4.395 | 2.247 / 2.700 | 1.976 / 2.304 | 43.5 |
| graph-roots | 1,000,000 | 2 | uniform | 355.445 / 369.292 | 148.638 / 151.535 | 149.886 / 153.584 | 32.0 |
| graph-roots | 1,000,000 | 2 | mixed | 361.225 / 374.285 | 154.431 / 157.321 | 154.441 / 158.075 | 56.0 |
| graph-pages | 100,000 | 8 | uniform | 0.803 / 1.179 | 0.433 / 0.706 | 0.548 / 2.190 | 7.9 |
| graph-pages | 100,000 | 8 | mixed | 1.066 / 1.163 | 0.798 / 0.996 | 0.731 / 1.683 | 9.9 |
| graph-pages | 1,000,000 | 8 | uniform | 12.772 / 14.196 | 4.187 / 5.256 | 3.519 / 4.237 | 78.7 |
| graph-pages | 1,000,000 | 8 | mixed | 12.540 / 13.829 | 6.060 / 6.914 | 4.691 / 5.800 | 96.2 |

## Findings

- At 10k leaves, one thread was faster for both direct page cases. With two motion columns at 100k, worker dispatch mostly consumed the median gain and p95 increased.
- At 1M leaves with eight motion columns, median page updates were 3.63x faster on eight workers in the uniform case and 2.67x faster in the mixed case. Their p95 times were 4.237 ms and 5.800 ms.
- Multi-hop work across independent roots gained roughly 2.0x to 2.4x at the median. At 1M leaves it still took about 149 to 154 ms with workers, well above a 60 Hz frame budget. Eight workers offered little additional throughput for this root layout.

The commands and scenario definitions are in the [benchmark guide](./README.md).

