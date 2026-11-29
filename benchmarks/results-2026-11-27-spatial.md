# Dark Star spatial simulation benchmarks

Run on 27 November 2026 on Windows with an Intel Core i7-14650HX (24 logical CPUs). Node v24.7.0 measured simulation and CPU render extraction. Chromium 157.0.8103.39 added a WebGL 2 point upload, draw and one-pixel readback. The reported WebGL renderer was "ANGLE (Intel, Intel(R) UHD Graphics (0x0000A78B) Direct3D11 vs_5_0 ps_5_0, D3D11)".

Each timed frame includes movement, spatial membership updates and any resulting synchronization, collision detection and velocity response, hit accounting, viewport culling, and render extraction. Both variants used two base archetypes, mixed component layouts and the same seeded spheres and axis-aligned boxes. Stable has static spheres and confined moving boxes. Moving lets all bodies cross cells. Combat starts two thirds of bodies in a smaller volume and moves them faster.

## Frame time

Each cell gives **p50 / p95 in ms**. The 200k cases used 4 warmup frames and 12 measured frames. The 500k and 1M cases used 3 warmup frames and 8 measured frames. At those sample counts p95 is the largest measured sample, so treat it as a short-run observation. Four-worker cases were measured at 200k. Worker counts are in addition to the calling thread.

### Node

| Bodies | Scene | Relationships 1 thread | Packed 1 thread | Relationships 4 workers | Packed 4 workers | Relationships 8 workers | Packed 8 workers |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 200,000 | stable | 106.4 / 112.2 | 228.1 / 1,020.8 | 45.7 / 53.5 | 30.3 / 44.0 | 46.2 / 64.1 | 22.8 / 29.9 |
| 200,000 | moving | 345.4 / 370.0 | 264.8 / 396.1 | 97.0 / 141.7 | 55.2 / 60.1 | 104.8 / 128.9 | 43.3 / 53.1 |
| 200,000 | combat | 474.2 / 510.9 | 432.5 / 591.0 | 137.2 / 156.5 | 89.0 / 93.3 | 140.2 / 188.0 | 63.3 / 66.8 |
| 500,000 | stable | 557.3 / 644.9 | 546.2 / 623.5 | - | - | 102.0 / 109.8 | 76.8 / 81.5 |
| 500,000 | moving | 1,240.7 / 1,276.4 | 780.8 / 788.5 | - | - | 268.4 / 293.9 | 129.4 / 135.3 |
| 500,000 | combat | 1,549.3 / 1,618.7 | 1,560.9 / 1,625.1 | - | - | 336.0 / 377.5 | 247.7 / 257.7 |
| 1,000,000 | stable | 1,294.2 / 1,314.8 | 1,312.4 / 1,322.5 | - | - | 228.4 / 249.8 | 210.5 / 227.6 |
| 1,000,000 | moving | 2,655.3 / 2,692.5 | 2,733.0 / 2,773.0 | - | - | 520.6 / 545.9 | 424.3 / 447.7 |
| 1,000,000 | combat | 5,853.8 / 6,400.8 | 6,319.4 / 6,425.8 | - | - | 1,081.5 / 1,162.1 | 951.1 / 1,062.9 |

### Chromium

| Bodies | Scene | Relationships 1 thread | Packed 1 thread | Relationships 4 workers | Packed 4 workers | Relationships 8 workers | Packed 8 workers |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 200,000 | stable | 103.4 / 105.5 | 90.4 / 94.2 | 33.5 / 36.8 | 25.8 / 28.4 | 28.1 / 32.5 | 18.3 / 20.4 |
| 200,000 | moving | 203.8 / 229.9 | 175.2 / 179.8 | 72.0 / 83.3 | 47.9 / 49.3 | 56.6 / 68.9 | 32.7 / 37.4 |
| 200,000 | combat | 327.2 / 346.2 | 304.1 / 314.1 | 111.6 / 124.8 | 81.5 / 95.0 | 82.0 / 109.7 | 55.6 / 57.1 |
| 500,000 | stable | 386.9 / 398.2 | 381.0 / 387.0 | - | - | 78.4 / 82.7 | 67.5 / 71.3 |
| 500,000 | moving | 834.3 / 846.1 | 793.3 / 809.0 | - | - | 182.3 / 192.4 | 130.5 / 131.9 |
| 500,000 | combat | 1,560.9 / 1,655.1 | 1,596.2 / 1,624.3 | - | - | 317.0 / 366.3 | 250.1 / 293.2 |
| 1,000,000 | stable | 1,343.9 / 1,356.2 | 1,334.0 / 1,364.6 | - | - | 218.7 / 220.8 | 210.3 / 219.6 |
| 1,000,000 | moving | 2,700.9 / 2,750.4 | 2,760.8 / 3,119.8 | - | - | 490.7 / 1,158.4 | 418.5 / 423.7 |
| 1,000,000 | combat | 5,836.6 / 6,084.4 | 6,159.1 / 6,224.7 | - | - | 1,017.1 / 1,057.7 | 923.5 / 932.4 |

## Index update and storage at eight workers

Membership time is the average per frame including warmup and any synchronization. Relocations count leaf changes per frame on average. Reported storage adds the body and node table pages, position snapshot and packed membership buffers. Worker metadata, local collision scratch, the entity index, and render buffers are outside this storage total.

| Runtime | Bodies | Scene | Relocations/frame | Relationships update ms | Packed update ms | Relationships MiB | Packed MiB |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| Node | 200,000 | stable | 0 | 0.00 | 0.00 | 143.3 | 22.2 |
| Node | 200,000 | moving | 4,818 | 27.58 | 0.38 | 143.3 | 22.2 |
| Node | 200,000 | combat | 10,734 | 44.22 | 0.61 | 143.3 | 24.2 |
| Node | 500,000 | stable | 0 | 0.01 | 0.01 | 152.5 | 54.4 |
| Node | 500,000 | moving | 11,439 | 62.64 | 0.73 | 152.5 | 54.4 |
| Node | 500,000 | combat | 28,658 | 73.92 | 1.15 | 164.8 | 58.4 |
| Node | 1,000,000 | stable | 0 | 0.00 | 0.01 | 167.7 | 108.8 |
| Node | 1,000,000 | moving | 22,598 | 61.33 | 1.21 | 167.7 | 108.8 |
| Node | 1,000,000 | combat | 57,731 | 136.58 | 2.17 | 201.9 | 116.8 |
| Chromium | 200,000 | stable | 0 | 0.00 | 0.00 | 143.3 | 22.2 |
| Chromium | 200,000 | moving | 4,818 | 12.14 | 0.24 | 143.3 | 22.2 |
| Chromium | 200,000 | combat | 10,734 | 20.33 | 0.40 | 143.3 | 24.2 |
| Chromium | 500,000 | stable | 0 | 0.00 | 0.00 | 152.5 | 54.4 |
| Chromium | 500,000 | moving | 11,439 | 28.44 | 0.60 | 152.5 | 54.4 |
| Chromium | 500,000 | combat | 28,658 | 57.59 | 0.98 | 164.8 | 58.4 |
| Chromium | 1,000,000 | stable | 0 | 0.00 | 0.01 | 167.7 | 108.8 |
| Chromium | 1,000,000 | moving | 22,598 | 52.54 | 1.31 | 167.7 | 108.8 |
| Chromium | 1,000,000 | combat | 57,731 | 108.84 | 1.93 | 201.9 | 116.8 |

## Interpretation

- **Packed had the lower median in all 18 matched eight-worker cases.** Its biggest advantage was in the 200k Node moving case at 2.42x. At 1M in the moving case, the gain was 1.23x on Node and 1.17x in Chromium.
- **Crossing a leaf is considerably cheaper in the packed index.** At 500k in the moving Node case, memberships took 62.64 ms per frame with relationships and 0.73 ms with packed storage. The relationship path already caches its destination tables and makes one registry move per crossing. That move copies a component row, compacts the source page, and can lead to storage publication. The packed update edits slot spans and publishes when backing storage grows.
- **The same simulated volume grows denser with body count.** All reported cases have 4,096 leaves. The preliminary depth-five attempt was stopped at about 28 GiB of process working set while the 500k relationship case was running with four workers. Relationship targets create table-index entries that grow with table ID and are replicated by workers. The measured matrix uses the same shallower topology for both indexes.
- **The dense million-body tick exceeds a real-time frame budget.** Even with packed membership close to 2 ms, the full 1M combat frame takes about 0.9 to 1.0 seconds at eight workers. The lightest case in the large matrix was the 200k packed stable scene in Chromium at 18.3 ms, above the 16.7 ms available for a 60 Hz frame. Each active body resolves one contact in one pass. An external rigid-body engine comparison would need equivalent collision and solver work.
- **Single-thread timings are more mixed.** The 200k Node packed stable case had a large stall in the matrix. With each variant run in its own fresh Node process using the same warmup and sample counts, relationships gave 105.2 / 107.2 ms and packed gave 89.6 / 99.3 ms. The table retains the original matrix timings.

Across the 84 timed cases, the two indexes, execution modes, and runtimes agreed on final checksums, contact counts, visible counts and relocations for matching seeds and frame counts. The harness also checks every body's membership and verifies sampled collision results against a brute-force search.

## Reproduce

```sh
node benchmarks/cli.mjs --scenarios=octree-ecs,octree-pack --counts=200000 --archetypes=2 --layouts=mixed --workers=4,8 --modes=single,parallel --loops=raw --warmup=4 --samples=12
node benchmarks/cli.mjs --scenarios=octree-ecs,octree-pack --counts=500000,1000000 --archetypes=2 --layouts=mixed --workers=8 --modes=single,parallel --loops=raw --warmup=3 --samples=8
```

Add `--runtime=chromium` to run the same matrix in the browser. Set `ECS_CHROMIUM_BIN` to use a local Chromium executable.

