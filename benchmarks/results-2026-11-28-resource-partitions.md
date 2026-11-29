# Resource partition scheduling benchmark

Measured 28 November 2026 on Windows with an Intel(R) Core(TM) i7-14650HX. Node v24.7.0 runs CPU vertex extraction. Chromium 157.0.8103.39 also draws the scene in WebGL 2 and reads back a pixel.

Each comparison uses eight workers, two archetypes, and identical entities, slab ranges, collision tests, and response. The manual mode registers and enables systems for the active slab ranges. The manual queue mode submits those systems through the shared queue. The resource partition mode registers one system for packing and one for detection, then submits their active regions through the same queue. The calling thread can claim jobs in both queue modes.

Fixed-density and dense combat results pool two passes with reversed mode order. Each pass uses six warmups and 16 measured ticks. The sleeping and wake cases start with 10% of bodies awake and use four warmups and 12 measured ticks in one pass. Timing cells report median / p95 milliseconds per complete tick.

At one million bodies in dense combat, resource partitions used two registered packing and detection systems and averaged 32 worker requests per tick. Manual dispatch used 130 systems and averaged 137.5 requests. Both queue modes delivered similar median times. Chromium's p95 for that scene exceeded 600 ms in all three modes, so compare its medians alongside those tail spikes.

## Frame timings

| Runtime | Scene | Bodies | Manual | Manual queue | Resource partitions | Median change vs manual queue |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Chromium | Fixed density | 10,000 | 2.36 / 2.75 | 2.29 / 3.25 | 2.29 / 2.83 | 0.1% |
| Chromium | Fixed density | 200,000 | 15.84 / 16.40 | 14.80 / 16.36 | 15.19 / 16.41 | 2.6% |
| Chromium | Fixed density | 500,000 | 37.62 / 38.53 | 35.37 / 36.99 | 35.16 / 36.63 | -0.6% |
| Chromium | Fixed density | 1,000,000 | 79.00 / 86.68 | 75.04 / 77.13 | 73.93 / 75.88 | -1.5% |
| Chromium | Dense combat | 10,000 | 2.35 / 2.86 | 2.45 / 3.04 | 2.33 / 3.30 | -5.0% |
| Chromium | Dense combat | 200,000 | 22.96 / 25.64 | 21.69 / 22.82 | 21.62 / 23.31 | -0.3% |
| Chromium | Dense combat | 500,000 | 80.08 / 86.32 | 73.50 / 77.61 | 74.05 / 78.19 | 0.7% |
| Chromium | Dense combat | 1,000,000 | 240.18 / 618.74 | 217.50 / 642.79 | 217.37 / 602.19 | -0.1% |
| Chromium | Sleeping, fixed density | 100,000 | 14.81 / 27.98 | 12.99 / 14.54 | 13.13 / 14.55 | 1.1% |
| Chromium | Wake chain | 100,000 | 15.20 / 19.38 | 14.60 / 17.89 | 14.64 / 19.51 | 0.3% |
| Node | Fixed density | 10,000 | 1.56 / 2.53 | 1.53 / 2.32 | 1.70 / 2.31 | 11.4% |
| Node | Fixed density | 200,000 | 13.47 / 15.18 | 12.35 / 13.38 | 13.14 / 14.93 | 6.4% |
| Node | Fixed density | 500,000 | 34.15 / 35.92 | 31.31 / 32.47 | 31.36 / 33.21 | 0.1% |
| Node | Fixed density | 1,000,000 | 73.05 / 74.88 | 68.84 / 71.79 | 69.68 / 74.92 | 1.2% |
| Node | Dense combat | 10,000 | 1.54 / 2.12 | 1.48 / 2.17 | 1.42 / 2.45 | -4.4% |
| Node | Dense combat | 200,000 | 19.22 / 20.72 | 17.89 / 19.37 | 17.74 / 19.88 | -0.8% |
| Node | Dense combat | 500,000 | 70.73 / 75.68 | 65.70 / 68.70 | 65.14 / 70.75 | -0.9% |
| Node | Dense combat | 1,000,000 | 218.85 / 236.12 | 202.04 / 214.55 | 201.67 / 213.41 | -0.2% |
| Node | Sleeping, fixed density | 100,000 | 13.04 / 14.24 | 11.85 / 12.93 | 12.19 / 13.33 | 2.9% |
| Node | Wake chain | 100,000 | 13.64 / 19.02 | 13.40 / 17.60 | 13.50 / 20.04 | 0.8% |

## Worker requests and stage costs

Worker requests count one request per recipient and exclude sync traffic. Each stage mean includes warmup. The mode triplets are manual / manual queue / resource partitions.

| Runtime | Scene | Bodies | Worker requests per tick | Mean packing ms | Mean search ms | Registered pack and detect systems |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Chromium | Fixed density | 10,000 | 28 / 24 / 24 | 0.22 / 0.20 / 0.22 | 0.76 / 0.67 / 0.71 | 26 / 26 / 2 |
| Chromium | Fixed density | 200,000 | 61 / 32 / 32 | 1.59 / 1.44 / 1.47 | 7.64 / 6.92 / 6.76 | 66 / 66 / 2 |
| Chromium | Fixed density | 500,000 | 92 / 32 / 32 | 3.15 / 2.73 / 2.72 | 19.05 / 16.84 / 16.54 | 90 / 90 / 2 |
| Chromium | Fixed density | 1,000,000 | 90 / 32 / 32 | 7.78 / 7.01 / 6.75 | 40.70 / 37.85 / 37.24 | 76 / 76 / 2 |
| Chromium | Dense combat | 10,000 | 32 / 24 / 24 | 0.25 / 0.23 / 0.24 | 0.70 / 0.62 / 0.65 | 34 / 34 / 2 |
| Chromium | Dense combat | 200,000 | 61 / 32 / 32 | 1.52 / 1.31 / 1.32 | 13.58 / 12.29 / 11.88 | 66 / 66 / 2 |
| Chromium | Dense combat | 500,000 | 112 / 32 / 32 | 3.28 / 2.89 / 2.95 | 58.99 / 52.02 / 52.95 | 130 / 130 / 2 |
| Chromium | Dense combat | 1,000,000 | 137.5 / 32 / 32 | 8.04 / 6.54 / 6.62 | 195.78 / 175.11 / 175.51 | 130 / 130 / 2 |
| Chromium | Sleeping, fixed density | 100,000 | 50 / 32 / 32 | 0.67 / 0.78 / 0.78 | 8.42 / 5.09 / 4.94 | 54 / 54 / 2 |
| Chromium | Wake chain | 100,000 | 56 / 32 / 32 | 0.74 / 0.86 / 0.86 | 6.66 / 5.95 / 5.86 | 66 / 66 / 2 |
| Node | Fixed density | 10,000 | 28 / 24 / 24 | 0.21 / 0.21 / 0.22 | 0.79 / 0.77 / 0.84 | 26 / 26 / 2 |
| Node | Fixed density | 200,000 | 61 / 32 / 32 | 1.57 / 1.44 / 1.59 | 8.03 / 6.98 / 7.11 | 66 / 66 / 2 |
| Node | Fixed density | 500,000 | 92 / 32 / 32 | 3.52 / 3.13 / 3.01 | 17.95 / 15.55 / 15.92 | 90 / 90 / 2 |
| Node | Fixed density | 1,000,000 | 90 / 32 / 32 | 8.86 / 7.90 / 8.07 | 37.35 / 35.33 / 35.27 | 76 / 76 / 2 |
| Node | Dense combat | 10,000 | 32 / 24 / 24 | 0.25 / 0.26 / 0.26 | 0.78 / 0.76 / 0.73 | 34 / 34 / 2 |
| Node | Dense combat | 200,000 | 61 / 32 / 32 | 1.59 / 1.50 / 1.47 | 13.46 / 11.96 / 11.83 | 66 / 66 / 2 |
| Node | Dense combat | 500,000 | 112 / 32 / 32 | 3.50 / 3.07 / 3.19 | 55.02 / 49.71 / 49.61 | 130 / 130 / 2 |
| Node | Dense combat | 1,000,000 | 137.5 / 32 / 32 | 8.57 / 7.39 / 7.13 | 186.34 / 169.69 / 170.37 | 130 / 130 / 2 |
| Node | Sleeping, fixed density | 100,000 | 50 / 32 / 32 | 0.77 / 0.81 / 0.82 | 6.22 / 5.26 / 5.44 | 54 / 54 / 2 |
| Node | Wake chain | 100,000 | 56 / 32 / 32 | 0.94 / 0.95 / 0.98 | 7.31 / 6.44 / 7.01 | 66 / 66 / 2 |

## Verification

All 108 timed cases matched across modes and runtimes on final checksums, contact counts, visibility, candidate and pair counts, and sleep or wake transitions where applicable.
