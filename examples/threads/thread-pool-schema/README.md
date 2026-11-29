# Thread Pool + Schema

Demonstrates shared-buffer parallel processing with `@dark-star/schema` and
`@dark-star/threads`.

What the example does:
- Main thread creates a `SharedArrayBuffer` and writes AoS data into it.
- A thread pool is initialized and receives the shared buffer.
- Each worker rebuilds its AoS view and processes a range of records.
- Results are written back into the shared buffer (no data is posted back).
- The UI reads results directly from the buffer and compares single-thread vs pooled runs.

Run the example:

```bash
pnpm exec tsc -p examples/threads/thread-pool-schema/tsconfig.json
pnpm dlx vite examples/threads/thread-pool-schema --open
```

`SharedArrayBuffer` requires cross-origin isolation. When serving in the browser,
ensure `Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp` headers are set (Vite supports this
via server headers).
