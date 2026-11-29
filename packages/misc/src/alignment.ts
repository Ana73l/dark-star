/**
 * Returns the next cache-line-aligned offset.
 *
 * Assumes a 64-byte cache line. Useful for minimizing false sharing when
 * allocating adjacent buffers.
 *
 * @param offset - Current byte offset.
 * @returns The next aligned byte offset.
 *
 * @example
 * ```ts
 * const aligned = alignToCacheLine(36); // 64
 * ```
 */

/**
 * Cache line size used for alignment.
 */
export const CACHE_LINE_SIZE = 64;
/**
 * Bitmask for cache line alignment.
 */
export const CACHE_LINE_MASK = CACHE_LINE_SIZE - 1;

/**
 * Returns the next cache-line-aligned offset.
 *
 * @param offset - Current byte offset.
 * @returns The next aligned byte offset.
 *
 * @example
 * ```ts
 * const aligned = alignToCacheLine(36); // 64
 * ```
 */
export const alignToCacheLine = (offset: number): number =>
	(offset + CACHE_LINE_MASK) & ~CACHE_LINE_MASK;

/**
 * Checks whether an offset is cache-line aligned.
 *
 * @param offset - Current byte offset.
 * @returns True when aligned to the cache line size.
 */
export const isCacheLineAligned = (offset: number): boolean =>
	(offset & CACHE_LINE_MASK) === 0;

/**
 * Aligns an offset to an arbitrary alignment.
 *
 * @param offset - Current byte offset.
 * @param alignment - Alignment in bytes.
 * @returns The next aligned byte offset.
 */
export const alignUp = (offset: number, alignment: number): number =>
	alignment === 0 ? offset : (offset + alignment - 1) & ~(alignment - 1);
