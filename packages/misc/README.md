# @dark-star/misc

Shared, runtime-safe utilities used across `@dark-star` packages.

## What this provides

- `assert(...)`: lightweight runtime assertions with type narrowing.
- Runtime flags: `IS_NODE`, `IS_DENO`, `IS_ELECTRON`, `IS_BROWSER`, `HAS_WORKER_GLOBAL`, `HAS_WORKER_SCOPE`,
  `IS_MAIN_THREAD`, `IS_WORKER`, `CORES_COUNT`.
- Type helpers: `PickFunctions<T>`, `Promisify<T>`.
- Typed array unions: `TypedArray`, `TypedArrayConstructor`.

## Install

```bash
pnpm add @dark-star/misc
```
```bash
npm i @dark-star/misc
```

## Usage

```ts
import { assert, IS_WORKER, CORES_COUNT, TypedArray, TypedArrayConstructor } from '@dark-star/misc';

assert(CORES_COUNT > 0, 'CPU count is required');

if (!IS_WORKER) {
    // main-thread work
}
```

## API Notes

- `assert(...)` is a tiny runtime guard with type narrowing. Use the `false`
  overload for unreachable branches.
- Runtime flags are best-effort and are intentionally lightweight.
- `PickFunctions` and `Promisify` are geared toward worker RPC proxies.
- `TypedArray`/`TypedArrayConstructor` include numeric and bigint arrays.

## Notes

- `CORES_COUNT` falls back to `1` when the runtime does not expose CPU info.
