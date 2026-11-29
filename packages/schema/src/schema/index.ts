export * from './field';
/**
 * Namespace export for all built-in field helpers.
 *
 * @example
 * ```ts
 * import { fields } from '@dark-star/schema';
 *
 * const Metrics = {
 * 	latencyMs: fields.float32,
 * 	throughput: fields.float32
 * };
 * ```
 */
export * as fields from './field';
export * from './schema';
