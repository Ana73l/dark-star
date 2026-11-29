# Integrated arena frame benchmark

Measured November 27, 2026 on Windows x64 with an Intel Core i7-14650HX and 24 logical CPUs. Chromium 157.0.8103.39 used WebGL 2 on Intel UHD Graphics through ANGLE and Direct3D 11. Node v24.7.0 ran CPU vertex extraction. The case settings were 32 archetypes, mixed layouts, 60 warmup ticks, and 240 measured ticks. Four and eight workers are pool sizes in addition to the main thread.

Every tick runs steering, integration, a shared spatial grid, nearest circle contact detection and response, damage, lifetimes, render extraction, and deferred destruction and replacement. Chromium uploads visible points and draws to a 1280×720 offscreen target with a one-pixel readback to complete the draw. The simulation uses a fixed 60 Hz timestep and samples run back to back. The arena uses one contact pass per actor and one point draw.

## Chromium with WebGL

Each timing cell reports **p50 / p95 / p99 in milliseconds**. Late frames exceeded 16.67 ms out of 240.

| Actors | Single thread | 4 workers | 8 workers | Late frames, single / 4 / 8 |
| ---: | ---: | ---: | ---: | ---: |
| 10,000 | 2.29 / 2.65 / 3.01 | 1.28 / 1.57 / 1.84 | 1.46 / 1.68 / 1.92 | 0 / 0 / 0 |
| 50,000 | 10.45 / 11.39 / 12.00 | 4.09 / 4.49 / 4.64 | 3.44 / 3.94 / 5.03 | 0 / 0 / 0 |
| 100,000 | 21.71 / 23.30 / 24.17 | 7.32 / 7.77 / 8.48 | 6.11 / 6.67 / 6.98 | 240 / 0 / 0 |
| 200,000 | 39.66 / 41.61 / 42.59 | 14.76 / 15.68 / 17.67 | 11.52 / 13.20 / 13.78 | 240 / 5 / 0 |
| 500,000 | 117.36 / 130.86 / 145.34 | 38.79 / 40.57 / 41.47 | 31.87 / 38.86 / 44.46 | 240 / 240 / 240 |
| 1,000,000 | 265.76 / 439.60 / 612.03 | 105.32 / 132.88 / 157.72 | 94.21 / 105.57 / 121.64 | 240 / 240 / 240 |

At 200,000 actors, eight workers fit all 240 ticks within the 60 Hz budget and the worst measured tick was 14.25 ms. At 500,000 and 1,000,000 actors every sampled tick exceeded the budget in all three modes.

## Node with CPU vertex extraction

| Actors | Single thread | 4 workers | 8 workers | Late frames, single / 4 / 8 |
| ---: | ---: | ---: | ---: | ---: |
| 10,000 | 1.40 / 1.68 / 2.04 | 0.72 / 0.92 / 1.04 | 0.72 / 0.94 / 1.26 | 0 / 0 / 0 |
| 50,000 | 8.37 / 9.15 / 9.75 | 3.13 / 3.46 / 4.16 | 2.63 / 2.91 / 3.16 | 1 / 0 / 0 |
| 100,000 | 23.88 / 34.39 / 43.36 | 7.22 / 8.65 / 9.37 | 8.09 / 9.43 / 10.00 | 240 / 0 / 0 |
| 200,000 | 47.44 / 58.97 / 71.67 | 15.75 / 18.76 / 24.22 | 16.43 / 18.89 / 19.79 | 240 / 59 / 97 |
| 500,000 | 153.60 / 174.26 / 185.25 | 45.04 / 56.29 / 70.58 | 28.28 / 30.49 / 31.94 | 240 / 240 / 240 |
| 1,000,000 | 362.36 / 444.13 / 583.98 | 96.21 / 116.81 / 169.41 | 63.29 / 96.39 / 112.27 | 240 / 240 / 240 |

All Node and Chromium modes produced matching final checksums, contact counts, visible counts, and replacement totals at each population. Each case also verified unique live actor slots, valid positions, positive lifetimes and health after command commit, and the expected number of rendered or extracted frames. Chromium verified its framebuffer output with a known point after sampling.

## Where time went

The following are means from the eight-worker runs including warmup, in milliseconds. The grid rebuild is a serial step. The one-million case averaged 1,977 replacements per tick across sampling and warmup, used 55 MiB of ECS table buffers, and sent 16 worker storage updates during sampling in each pooled configuration.

| Runtime | Actors | Visible in final frame | Mean grid | Mean extraction | Mean draw and readback |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chromium | 200,000 | 49,980 | 1.97 | 0.93 | 2.27 |
| Chromium | 1,000,000 | 249,994 | 20.01 | 8.03 | 7.18 |
| Node | 200,000 | 49,980 | 4.13 | 1.66 | — |
| Node | 1,000,000 | 249,994 | 18.73 | 7.15 | — |

In a separate single-thread Node profile of 100 integrated ticks at 200,000 actors, the contact search and its system callback accounted for 80.6% of 2,994 CPU samples. At one million, Chromium's serial grid rebuild averaged 20.01 ms with eight workers, beyond the whole 60 Hz budget on its own in that run. Node and Chromium measurements come from separate processes and runtimes.

```sh
pnpm run benchmark --runtime=chromium --scenarios=arena --counts=10000,50000,100000,200000,500000,1000000 --archetypes=32 --layouts=mixed --workers=4,8 --modes=single,parallel --loops=raw --warmup=60 --samples=240
```

Use `--runtime=node` to reproduce the CPU case or add `--json` for individual sample times and the workload diagnostics.
