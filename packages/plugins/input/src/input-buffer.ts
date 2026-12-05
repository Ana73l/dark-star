/**
 * Allocates the backing buffer for a device's published tick snapshot.
 *
 * @remarks
 * Uses shared memory when the host exposes it, so ECS workers can create views
 * over the same bytes. An ordinary buffer supports local worlds on hosts without
 * shared memory. The device allocates its pending input separately on the main thread.
 *
 * @param bytes - Size of the snapshot in bytes.
 * @returns A zero-initialized backing buffer.
 */
export const allocateInputBuffer = (bytes: number): ArrayBufferLike =>
    typeof SharedArrayBuffer === 'function' ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes);
