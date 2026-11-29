# Threads + Schema Example

Demonstrates using `@dark-star/schema` to define a SoA layout and
`@dark-star/threads` to offload heavy batch processing to a worker.

Files:
- `src/main.ts`: runs work on the main thread or worker and updates the UI
- `src/worker.ts`: analyzes the data and returns summary results
- `index.html`: browser UI that highlights main-thread blocking

Run with a bundler or runtime that supports module workers.

For the browser demo, check the TypeScript and run Vite to serve the source.

```bash
pnpm exec tsc -p examples/threads/thread-schema/tsconfig.json
pnpm dlx vite examples/threads/thread-schema --open
```

Click "Run on main thread" to see the ticker pause and a large max-frame-gap reported.
Click "Run on worker thread" to compare it with a smooth ticker and a much smaller gap.

The example includes a short CPU spin to make the main-thread stall obvious.
Adjust the record count to see how data volume impacts responsiveness.
