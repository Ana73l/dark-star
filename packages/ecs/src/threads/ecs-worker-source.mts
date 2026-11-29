/**
 * @internal
 *
 * URL constructor used to resolve the worker module in the ESM build.
 *
 * @param path - Relative path to the worker module.
 * @param base - URL of the module resolving the path.
 * @returns A URL that can be passed to the worker loader.
 */
declare const URL: new (path: string, base: string) => { toString(): string };

/**
 * @internal
 *
 * URL of the ECS worker entry module relative to the ESM build.
 */
export const ecsWorkerSource = new URL('../worker/ecs-worker-entry.js', (import.meta as { url: string }).url);
