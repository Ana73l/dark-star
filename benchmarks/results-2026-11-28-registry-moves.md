# Structural moves and entity index lookup

Measured on Windows with Node 24.7.0 and an Intel Core i7-14650HX. All churn cases used 32 mixed archetypes and toggled a data component on the same 1% of entities per tick. Timings are median / p95 milliseconds.

## Complete frames with eight workers

Each pass ran 30 warmups and 100 measured ticks. The table pools three interleaved passes each for the baseline and combined index lookup, and two for the payload batching prototype.

| Entities | Baseline | Combined index lookup | Payload batching prototype |
| ---: | ---: | ---: | ---: |
| 200,000 | 2.53 / 3.78 | 2.52 / 4.37 | 2.62 / 4.07 |
| 500,000 | 6.16 / 8.55 | 6.15 / 14.71 | 6.70 / 9.45 |
| 1,000,000 | 23.15 / 27.50 | 22.05 / 27.37 | 25.32 / 31.87 |

The index candidate saved 1.10 ms at the 1M median in the pooled frame results. The 500k p95 was higher in the pooled comparison, with one index pass at 15.70 ms and the other two at 8.24 and 7.91 ms. Whole-frame tail latency varied across passes.

## Paired command recording and commit

Both registries ran in one Node process and alternated measurement order. Each version ran 30 warmups and 120 measured ticks. This measurement includes recording commands, coalescing, row movement, and compaction. The fixtures used shared buffers.

| Entities | Moves per tick | Baseline | Combined index lookup | Median saved |
| ---: | ---: | ---: | ---: | ---: |
| 200,000 | 2,000 | 1.36 / 1.92 | 1.23 / 1.79 | 0.14 ms |
| 500,000 | 5,000 | 3.93 / 5.46 | 3.57 / 5.42 | 0.36 ms |
| 1,000,000 | 10,000 | 10.63 / 15.90 | 9.12 / 13.51 | 1.51 ms |

Two traced arena passes per version at 1M and 16 workers produced matching checksums, contact counts, visible counts, and respawn totals. Arena timings varied across passes and gave no consistent whole-frame speedup.

## Decision

Keep the combined table and row lookup. It validates the generation once on the affected move paths and updates live locations without writing a generation again. The registry owns one reusable location record.

Revert payload batching. The tested version was slower in all three pooled medians. A payload getter also observed a later entity that the batch had moved before the earlier payload was written. A regression test covers that ordering.
