# Dark Star pair-once spatial simulation

Run on 27 November 2026 on Windows with an Intel Core i7-14650HX (24 logical CPUs). Node v24.7.0 includes CPU render extraction. Chromium 157.0.8103.39 adds the WebGL 2 point upload, draw, and pixel readback using ANGLE (Intel, Intel(R) UHD Graphics (0x0000A78B) Direct3D11 vs_5_0 ps_5_0, D3D11).

The benchmark runs movement, shared fine-grid packing, collision detection, deepest-contact selection, response, hit tracking, and culling and render extraction. Plain JavaScript and both ECS modes use the same kernel and seeded bodies. The ECS worker mode assigns slab systems to workers, with separate buffers for contacts that cross a slab boundary. The old packed octree reference uses the same movement, contact rule and starting state for the fixed-volume moving and combat scenes.

## Frame time

Times are **p50 / p95 milliseconds per complete tick**. The 50k and 100k cases use 6 warmups and 20 samples, the 200k cases use 4 and 12, and the larger cases use 3 and 8. With 8 or 12 samples p95 is the highest observed value. Four-worker cases were measured through 200k. Worker counts are in addition to the calling thread. At 200k the moving case is also the fixed-density anchor.

### Node

| Bodies | Scene | Plain JS | ECS 1 thread | ECS 4 workers | ECS 8 workers | ECS 8 vs plain JS |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 50,000 | density | 21.7 / 22.9 | 23.0 / 24.8 | 7.9 / 8.5 | 5.7 / 6.5 | 3.84x |
| 100,000 | density | 45.1 / 46.6 | 45.5 / 48.0 | 16.1 / 16.5 | 11.0 / 11.4 | 4.10x |
| 200,000 | moving | 96.1 / 104.4 | 94.5 / 138.0 | 37.0 / 43.0 | 31.5 / 40.1 | 3.05x |
| 200,000 | combat | 190.0 / 202.6 | 207.4 / 236.2 | 52.7 / 57.9 | 40.4 / 52.2 | 4.70x |
| 500,000 | moving | 445.6 / 500.6 | 553.2 / 587.4 | - | 109.3 / 134.0 | 4.08x |
| 500,000 | combat | 872.7 / 923.4 | 674.7 / 729.0 | - | 136.1 / 145.8 | 6.41x |
| 500,000 | density | 246.2 / 271.5 | 260.9 / 269.4 | - | 63.6 / 74.6 | 3.87x |
| 1,000,000 | moving | 1,142.0 / 1,201.5 | 1,564.0 / 1,642.8 | - | 311.7 / 331.1 | 3.66x |
| 1,000,000 | combat | 3,037.7 / 3,119.7 | 3,099.5 / 3,261.2 | - | 586.2 / 614.2 | 5.18x |
| 1,000,000 | density | 732.1 / 772.5 | 528.9 / 559.7 | - | 122.0 / 133.9 | 6.00x |

### Chromium

| Bodies | Scene | Plain JS | ECS 1 thread | ECS 4 workers | ECS 8 workers | ECS 8 vs plain JS |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 50,000 | density | 25.9 / 27.9 | 26.4 / 30.5 | 9.2 / 11.7 | 7.1 / 8.2 | 3.64x |
| 100,000 | density | 62.8 / 83.1 | 65.8 / 82.5 | 21.8 / 25.8 | 17.0 / 18.5 | 3.70x |
| 200,000 | moving | 104.6 / 114.6 | 106.8 / 109.1 | 35.9 / 37.5 | 35.8 / 68.2 | 2.92x |
| 200,000 | combat | 160.9 / 171.2 | 165.7 / 175.6 | 53.5 / 56.8 | 38.0 / 41.7 | 4.23x |
| 500,000 | moving | 497.4 / 620.3 | 591.1 / 615.5 | - | 118.5 / 125.3 | 4.20x |
| 500,000 | combat | 1,003.1 / 1,057.2 | 984.6 / 1,063.2 | - | 187.4 / 202.4 | 5.35x |
| 500,000 | density | 367.0 / 386.2 | 341.4 / 360.3 | - | 56.3 / 57.9 | 6.52x |
| 1,000,000 | moving | 1,604.8 / 1,690.0 | 1,708.4 / 1,752.7 | - | 330.0 / 354.7 | 4.86x |
| 1,000,000 | combat | 3,215.6 / 3,377.9 | 3,197.6 / 3,416.4 | - | 613.3 / 632.4 | 5.24x |
| 1,000,000 | density | 763.4 / 834.4 | 753.0 / 846.8 | - | 220.7 / 234.4 | 3.46x |

## Previous packed octree versus pair-once grid

Both paths were run with eight workers on the same moving and combat scenes. This table shows median milliseconds per tick.

| Runtime | Bodies | Scene | Packed octree | Pair-once grid | Speedup |
| --- | ---: | --- | ---: | ---: | ---: |
| Node | 200,000 | moving | 44.0 | 31.5 | 1.40x |
| Node | 200,000 | combat | 69.7 | 40.4 | 1.73x |
| Node | 500,000 | moving | 136.8 | 109.3 | 1.25x |
| Node | 500,000 | combat | 327.7 | 136.1 | 2.41x |
| Node | 1,000,000 | moving | 569.1 | 311.7 | 1.83x |
| Node | 1,000,000 | combat | 1,293.9 | 586.2 | 2.21x |
| Chromium | 200,000 | moving | 37.4 | 35.8 | 1.04x |
| Chromium | 200,000 | combat | 70.5 | 38.0 | 1.86x |
| Chromium | 500,000 | moving | 154.9 | 118.5 | 1.31x |
| Chromium | 500,000 | combat | 302.1 | 187.4 | 1.61x |
| Chromium | 1,000,000 | moving | 510.3 | 330.0 | 1.55x |
| Chromium | 1,000,000 | combat | 1,432.6 | 613.3 | 2.34x |

## Work per tick at eight workers

The candidate count includes pairs rejected by bounding-box tests. Overlaps are distinct pairs whose bounding boxes overlap, and contacts are distinct pairs that pass the shape test. Packing and search times are per-frame averages including warmup. Search spans the first slab start to the last slab finish, including time between dispatched slabs.

| Runtime | Bodies | Scene | Candidates (millions) | Overlaps (millions) | Contacts (millions) | Pack ms | Search ms |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| Node | 50,000 | density | 0.48 | 0.08 | 0.06 | 0.92 | 4.39 |
| Node | 100,000 | density | 0.97 | 0.16 | 0.12 | 2.31 | 8.15 |
| Node | 200,000 | moving | 1.98 | 0.33 | 0.26 | 9.41 | 19.32 |
| Node | 200,000 | combat | 5.11 | 0.90 | 0.73 | 8.36 | 30.58 |
| Node | 500,000 | moving | 12.43 | 2.19 | 1.77 | 33.86 | 72.64 |
| Node | 500,000 | combat | 32.81 | 5.89 | 4.77 | 14.36 | 118.59 |
| Node | 500,000 | density | 4.99 | 0.85 | 0.68 | 19.14 | 37.01 |
| Node | 1,000,000 | moving | 49.81 | 8.89 | 7.20 | 97.36 | 201.78 |
| Node | 1,000,000 | combat | 131.44 | 23.68 | 19.19 | 102.40 | 471.02 |
| Node | 1,000,000 | density | 10.02 | 1.71 | 1.36 | 42.27 | 69.89 |
| Chromium | 50,000 | density | 0.48 | 0.08 | 0.06 | 0.85 | 4.41 |
| Chromium | 100,000 | density | 0.97 | 0.16 | 0.12 | 3.39 | 9.90 |
| Chromium | 200,000 | moving | 1.98 | 0.33 | 0.26 | 8.58 | 17.18 |
| Chromium | 200,000 | combat | 5.11 | 0.90 | 0.73 | 7.46 | 26.34 |
| Chromium | 500,000 | moving | 12.43 | 2.19 | 1.77 | 37.23 | 70.77 |
| Chromium | 500,000 | combat | 32.81 | 5.89 | 4.77 | 37.01 | 140.47 |
| Chromium | 500,000 | density | 4.99 | 0.85 | 0.68 | 13.58 | 35.50 |
| Chromium | 1,000,000 | moving | 49.81 | 8.89 | 7.20 | 96.91 | 207.76 |
| Chromium | 1,000,000 | combat | 131.44 | 23.68 | 19.19 | 90.54 | 483.22 |
| Chromium | 1,000,000 | density | 10.02 | 1.71 | 1.36 | 110.30 | 88.73 |

The octree was rerun with the shared contact geometry helper. Its earlier eight-worker timings came from a separate run. At 1M combat that run measured 951.1 ms on Node and 923.5 ms in Chromium. At 200k moving it measured 43.3 ms on Node and 32.7 ms in Chromium. See [the original spatial results](./results-2026-11-27-spatial.md).

## What the runs show

- The ECS worker version beat the matched plain JavaScript baseline in all 20 cases, with median speedups from 2.92x to 6.52x. Single-thread comparisons vary by case, even though they call the same search code.
- Fixed-density growth kept candidate work almost proportional to the population. The 200k anchor tested about 2 million pairs per tick. At 1M, the fixed-density scene tested 10.0 million, while the crowded scene tested 131.4 million.
- With eight workers the 100k fixed-density median was 11.0 ms on Node and 17.0 ms in Chromium. At 1M those grew to 122.0 and 220.7 ms. Dense combat took 586.2 and 613.3 ms.
- The shared grid is rebuilt on the calling thread every tick. At 1M crowded bodies its average packing time was 102.4 ms on Node and 90.5 ms in Chromium. Collision search remains the larger stage at this density.

All 88 timed cases agreed on checksums, final bodies with contacts, and visible bodies for matched inputs. The pair-once modes also agreed on the number of candidate pairs, bounding-box overlaps and exact contacts, and checked sampled contacts and normals against brute force.

## Reproduce

```sh
node benchmarks/cli.mjs --scenarios=grid-pairs,octree-pack --counts=200000 --archetypes=2 --layouts=mixed --spatial=moving,combat --modes=direct,single,parallel --workers=4,8 --loops=raw --warmup=4 --samples=12
node benchmarks/cli.mjs --scenarios=grid-pairs --counts=500000,1000000 --archetypes=2 --layouts=mixed --spatial=moving,combat,density --modes=direct,single,parallel --workers=8 --loops=raw --warmup=3 --samples=8
node benchmarks/cli.mjs --scenarios=grid-pairs --counts=50000,100000 --archetypes=2 --layouts=mixed --spatial=density --modes=direct,single,parallel --workers=4,8 --loops=raw --warmup=6 --samples=20
node benchmarks/cli.mjs --scenarios=octree-pack --counts=500000,1000000 --archetypes=2 --layouts=mixed --spatial=moving,combat --modes=parallel --workers=8 --loops=raw --warmup=3 --samples=8
```

Add `--runtime=chromium` to run the same configuration in the browser. Set `ECS_CHROMIUM_BIN` to use a local executable.
