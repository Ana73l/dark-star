/**
 * 64-bit hash value represented as a bigint.
 */
export type Hash64 = bigint;

const MASK_64 = (1n << 64n) - 1n;
const GOLDEN_GAMMA = 0x9E3779B97F4A7C15n;
const MULTIPLIER_1 = 0xBF58476D1CE4E5B9n;
const MULTIPLIER_2 = 0x94D049BB133111EBn;

const FNV_PRIME_64 = 0x100000001B3n;
const DEFAULT_SEED_64 = 0x243F6A8885A308D3n;
const LENGTH_SALT_SEED = 0xD1B54A32D192ED03n;

/**
 * Mixes a 64-bit value into a well-distributed hash.
 *
 * The function is deterministic and preserves the 64-bit space, making it
 * suitable for stable table fingerprints or component signatures.
 *
 * @param x - 64-bit input value.
 * @returns A mixed 64-bit hash value.
 *
 * @example
 * ```ts
 * const h1 = mix64(0n);
 * const h2 = mix64(1n);
 * ```
 */
export const mix64 = (x: Hash64): Hash64 => {
    let z = (x + GOLDEN_GAMMA) & MASK_64;
    z = (z ^ (z >> 30n)) * MULTIPLIER_1 & MASK_64;
    z = (z ^ (z >> 27n)) * MULTIPLIER_2 & MASK_64;
    return z ^ (z >> 31n);
};

/**
 * Produces a stable hash seed for an identifier.
 *
 * @param id - Identifier value.
 * @returns A 64-bit hash seed.
 *
 * @example
 * ```ts
 * const seed = seedForId(42n);
 * ```
 */
export const seedForId = (id: bigint): Hash64 => mix64(id);

/**
 * Produces a length-dependent salt to disambiguate hashes with the same
 * component fingerprint but different lengths.
 *
 * @param length - Collection length.
 * @returns A 64-bit hash salt.
 *
 * @example
 * ```ts
 * const salt = saltForLength(12);
 * ```
 */
export const saltForLength = (length: number): Hash64 => mix64(BigInt(length) ^ LENGTH_SALT_SEED);

/**
 * Computes a commutative fingerprint for a component/type list.
 *
 * Order does not affect the fingerprint. This is used as an intermediate
 * value before producing the final hash with the list length.
 *
 * @param type - List of component ids or identifiers.
 * @returns 64-bit fingerprint value.
 *
 * @example
 * ```ts
 * const fingerprint = getTypeFingerprint([1n, 2n, 3n]);
 * ```
 */
export const getTypeFingerprint = (type: ArrayLike<bigint>): Hash64 => {
    let fingerprint: Hash64 = 0n;

    for (let i = 0; i < type.length; i++) {
        fingerprint ^= seedForId(type[i]);
    }

    return fingerprint & MASK_64;
};

/**
 * Combines a fingerprint with the length to produce a final hash.
 *
 * @param fingerprint - Order-independent fingerprint value.
 * @param length - Number of items in the type list.
 * @returns 64-bit hash value.
 *
 * @example
 * ```ts
 * const fingerprint = getTypeFingerprint([1n, 2n]);
 * const hash = createHashFromFingerprint(fingerprint, 2);
 * ```
 */
export const createHashFromFingerprint = (fingerprint: Hash64, length: number): Hash64 =>
    mix64((fingerprint ^ saltForLength(length)) & MASK_64);

