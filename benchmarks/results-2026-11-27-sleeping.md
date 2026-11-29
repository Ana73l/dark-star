# Dark Star sleeping bodies and parallel grid packing

Run on 27 November 2026 on Windows with an Intel Core i7-14650HX (24 logical CPUs). Node v24.7.0 includes CPU render extraction. Chromium 157.0.8103.39 also uploads and draws points and reads back one pixel through ANGLE (Intel, Intel(R) UHD Graphics (0x0000A78B) Direct3D11 vs_5_0 ps_5_0, D3D11).

Each timed tick includes movement, grid preparation, pair search, contact response, state transitions when enabled, culling, and rendering. All runs use two base archetypes and the mixed component layout. Parallel runs use eight ECS workers in addition to the calling thread. With eight or ten measured ticks, p95 is the largest observed sample.

## All-active controls

The geometry and contact response match the previous pair-once benchmark. The new path computes cell keys during movement and distributes packing by slab. Search visits occupied cells, and contact data stays in scratch buffers. Times are milliseconds. The current run sampled eight ticks after three warmups. At 200k, moving and fixed density share the same seed and volume. Previous measurements came from a separate run. [Previous pair-once results](./results-2026-11-27-grid-pairs.md)

| Runtime | Bodies | Scene | Previous p50 | Current p50 | Current p95 | Grid average | Search average |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| Node | 200,000 | moving | 31.5 | 18.3 | 20.8 | 3.1 | 15.3 |
| Node | 200,000 | combat | 40.4 | 29.7 | 33.7 | 2.9 | 26.5 |
| Node | 200,000 | density | 31.5 | 18.7 | 23.8 | 2.8 | 15.9 |
| Node | 500,000 | moving | 109.3 | 65.3 | 67.1 | 6.8 | 55.3 |
| Node | 500,000 | combat | 136.1 | 124.5 | 135.0 | 6.3 | 117.3 |
| Node | 500,000 | density | 63.6 | 46.7 | 47.0 | 7.0 | 34.8 |
| Node | 1,000,000 | moving | 311.7 | 191.9 | 195.3 | 13.9 | 169.3 |
| Node | 1,000,000 | combat | 586.2 | 432.9 | 457.5 | 14.1 | 416.8 |
| Node | 1,000,000 | density | 122.0 | 94.3 | 94.9 | 15.0 | 69.0 |
| Chromium | 200,000 | moving | 35.8 | 22.1 | 26.2 | 2.8 | 15.9 |
| Chromium | 200,000 | combat | 38.0 | 34.7 | 39.9 | 2.4 | 28.0 |
| Chromium | 200,000 | density | 35.8 | 21.5 | 24.8 | 2.7 | 16.0 |
| Chromium | 500,000 | moving | 118.5 | 73.6 | 77.6 | 5.9 | 61.6 |
| Chromium | 500,000 | combat | 187.4 | 140.5 | 155.6 | 6.0 | 129.5 |
| Chromium | 500,000 | density | 56.3 | 52.1 | 55.9 | 6.5 | 38.4 |
| Chromium | 1,000,000 | moving | 330.0 | 209.0 | 225.1 | 14.0 | 183.1 |
| Chromium | 1,000,000 | combat | 613.3 | 459.2 | 484.0 | 13.7 | 431.6 |
| Chromium | 1,000,000 | density | 220.7 | 104.6 | 106.3 | 15.1 | 77.2 |

## Sleeping and wakeups

The starting percentage controls awake bodies at spawn. The fixed-volume wake scene overrides the state of its prelinked group so the projectile can wake it. Awake mean is calculated over the ten measured ticks. The end value follows those ticks and the two warmups. The three sleep scenes record different active populations than the all-active controls.

| Bodies | Scene | Start % | Initially awake | Mean awake | End awake | Node 1 thread p50 / p95 | Node 8 workers p50 / p95 | Chromium 1 thread p50 / p95 | Chromium 8 workers p50 / p95 |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 200,000 | sleep | 1 | 2,000 | 10,887 | 18,800 | 16.0 / 21.7 | 8.4 / 11.8 | 19.4 / 26.0 | 9.6 / 11.0 |
| 200,000 | sleep | 10 | 20,000 | 81,078 | 117,861 | 89.7 / 104.9 | 23.2 / 26.8 | 99.2 / 116.1 | 26.5 / 31.5 |
| 200,000 | wake | 1 | 2,000 | 69,034 | 136,193 | 127.4 / 158.3 | 39.9 / 43.9 | 143.3 / 175.2 | 45.2 / 50.0 |
| 200,000 | wake | 10 | 19,996 | 145,782 | 164,301 | 161.3 / 184.9 | 37.9 / 57.5 | 181.7 / 204.4 | 42.4 / 64.7 |
| 500,000 | sleep | 1 | 5,000 | 113,518 | 263,267 | 218.7 / 383.2 | 58.9 / 91.3 | 241.5 / 404.8 | 64.1 / 95.0 |
| 500,000 | sleep | 10 | 50,000 | 391,478 | 491,584 | 473.3 / 507.5 | 104.6 / 124.1 | 509.3 / 534.3 | 111.9 / 140.8 |
| 500,000 | sleep-density | 1 | 5,000 | 27,133 | 47,319 | 50.7 / 66.0 | 16.0 / 18.6 | 50.4 / 72.3 | 19.3 / 22.4 |
| 500,000 | sleep-density | 10 | 50,000 | 204,180 | 297,811 | 256.2 / 304.0 | 61.4 / 65.2 | 289.0 / 311.7 | 64.6 / 71.3 |
| 500,000 | wake | 1 | 5,000 | 304,715 | 387,030 | 670.5 / 748.3 | 158.9 / 192.4 | 707.8 / 780.7 | 164.8 / 204.5 |
| 500,000 | wake | 10 | 49,996 | 420,046 | 451,511 | 698.9 / 780.2 | 151.0 / 193.5 | 759.4 / 853.3 | 161.3 / 208.0 |
| 1,000,000 | sleep | 1 | 10,000 | 579,089 | 984,867 | 1,272.9 / 1,381.7 | 264.8 / 324.8 | 1,351.3 / 1,470.4 | 274.9 / 330.4 |
| 1,000,000 | sleep | 10 | 100,000 | 938,641 | 999,966 | 1,247.7 / 1,526.0 | 218.6 / 405.8 | 1,294.8 / 1,586.6 | 229.5 / 409.7 |
| 1,000,000 | sleep-density | 1 | 10,000 | 54,968 | 96,146 | 103.4 / 146.7 | 26.8 / 36.3 | 127.8 / 170.8 | 32.8 / 41.7 |
| 1,000,000 | sleep-density | 10 | 100,000 | 409,190 | 597,269 | 549.4 / 628.1 | 129.3 / 149.0 | 594.7 / 663.2 | 136.0 / 147.7 |
| 1,000,000 | wake | 1 | 10,000 | 720,283 | 835,110 | 2,296.3 / 2,443.5 | 483.4 / 602.4 | 2,369.6 / 2,446.8 | 500.3 / 606.9 |
| 1,000,000 | wake | 10 | 99,996 | 918,167 | 983,737 | 2,407.9 / 2,482.4 | 505.9 / 531.4 | 2,498.4 / 2,533.8 | 514.2 / 535.8 |

## Million-body wake and settle stages

One sample includes the complete tick and synchronization. This table reports mean candidates per tick plus the maximum individual stage times, including warmup. The wake-stage time includes collecting and merging the requests and moving ECS rows. It records the calling-thread system, with subsequent worker publication included in the full tick. The maxima for body counts and time may occur in different frames.

| Runtime | Scene | Start % | Candidates per tick (millions) | Peak wakes per tick | Peak wake-stage ms | Total new sleepers | Peak settle-stage ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Node | sleep | 1 | 29.70 | 134,663 | 136.8 | 0 | 4.2 |
| Node | sleep | 10 | 44.55 | 369,101 | 318.3 | 1 | 17.5 |
| Node | sleep-density | 1 | 0.88 | 10,521 | 16.5 | 203 | 1.0 |
| Node | sleep-density | 10 | 5.62 | 92,455 | 96.6 | 1,757 | 4.8 |
| Node | wake | 1 | 110.65 | 276,801 | 239.8 | 22 | 9.6 |
| Node | wake | 10 | 125.81 | 593,108 | 499.1 | 91 | 21.3 |
| Chromium | sleep | 1 | 29.70 | 134,663 | 131.5 | 0 | 5.0 |
| Chromium | sleep | 10 | 44.55 | 369,101 | 315.6 | 1 | 7.5 |
| Chromium | sleep-density | 1 | 0.88 | 10,521 | 17.2 | 203 | 1.2 |
| Chromium | sleep-density | 10 | 5.62 | 92,455 | 96.7 | 1,757 | 5.1 |
| Chromium | wake | 1 | 110.65 | 276,801 | 230.8 | 22 | 7.7 |
| Chromium | wake | 10 | 125.81 | 593,108 | 489.7 | 91 | 13.7 |

## Interpretation

- At one million moving bodies, grid preparation fell from 97 ms to 13.9 ms on Node and from 97 ms to 14.0 ms in Chromium. Grid time includes serial bucketing and the wall span of slab packing. Cell key calculations run during movement.
- At one million bodies and fixed density, the 1% start case had 10,000 bodies initially awake and 96,146 awake at the end. Median tick time reached 26.8 ms on Node and 32.8 ms in Chromium.
- Fixed-volume overlaps can wake most of the world. The million-body combat run with a 10% start woke up to 593,108 in one tick. Changing the tag moves ECS rows even though contact data now lives in scratch memory.
- A pilot compared direct registry transitions with the buffered command path on the same seeds. Direct edits were faster in the tested wake bursts and are applied together in one main-thread stage.

The benchmark uses one deepest contact per body and a prelinked resting group for the projectile test. A general rigid-body solver would also maintain dynamic contact and joint islands.

All 82 timed cases agreed across matching execution modes and runtimes on checksums, contact counts, visible counts, and the awake, wake and sleep history. Individual cases verify ECS tag and spatial membership consistency. Additional checks exercised same-tick cross-slab impact response, deduplication, and repeated sleep-wake cycles.

## Reproduce

```sh
node benchmarks/cli.mjs --scenarios=grid-pairs --counts=200000,500000,1000000 --archetypes=2 --layouts=mixed --spatial=moving,combat,density --modes=parallel --workers=8 --loops=raw --warmup=3 --samples=8
node benchmarks/cli.mjs --scenarios=grid-pairs --counts=200000,500000,1000000 --archetypes=2 --layouts=mixed --spatial=sleep,wake --awake=1,10 --modes=single,parallel --workers=8 --loops=raw --warmup=2 --samples=10
node benchmarks/cli.mjs --scenarios=grid-pairs --counts=500000,1000000 --archetypes=2 --layouts=mixed --spatial=sleep-density --awake=1,10 --modes=single,parallel --workers=8 --loops=raw --warmup=2 --samples=10
```

Add `--runtime=chromium` to run the same configuration in Chromium. Set `ECS_CHROMIUM_BIN` to use a local Chromium executable.
