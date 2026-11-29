import { mix64 } from './hash64';

const DEFAULT_BITS = 128;
const MIN_BITS = 32;
const BITS_PER_WORD = 32;
const WORD_SHIFT = 5;
const WORD_MASK = 31;
const LOW_32_MASK = 0xFFFF_FFFF;
const HIGH_32_SHIFT = 32n;
const GOLDEN_RATIO_32 = 0x9E3779B9;

const maskForBits = (bits: number): number => {
    let value = Math.max(MIN_BITS, Math.floor(bits));
    if ((value & (value - 1)) === 0) {
        return value - 1;
    }

    let next = 1;
    while (next < value) {
        next <<= 1;
    }

    return next - 1;
};

const hashToPair = (id: bigint): [number, number] => {
    const hash = mix64(id);
    const low = Number(hash & BigInt(LOW_32_MASK)) >>> 0;
    const high = Number((hash >> HIGH_32_SHIFT) & BigInt(LOW_32_MASK)) >>> 0;

    return [low, high || GOLDEN_RATIO_32];
};

/**
 * Compact probabilistic set membership filter.
 *
 * False positives are possible, false negatives are not. Intended for fast
 * pre-checks before more expensive membership tests.
 *
 * @example
 * ```ts
 * const filter = new BloomFilter(256);
 * filter.add(42n);
 * filter.mayHave(42n); // true
 * ```
 */
export class BloomFilter {
    #bits: Uint32Array;
    #mask: number;

    /**
     * Creates a new bloom filter.
     *
     * @param bitCount - Desired bit count. The filter rounds to a power of two
     * with a minimum size.
     */
    constructor(bitCount: number = DEFAULT_BITS) {
        const mask = maskForBits(bitCount);
        const bits = mask + 1;
        const wordCount = Math.max(1, Math.ceil(bits / BITS_PER_WORD));

        this.#bits = new Uint32Array(wordCount);
        this.#mask = mask;
    }

    /**
     * Adds an identifier to the filter.
     *
     * @param id - Identifier value.
     */
    public add(id: bigint): void {
        const [h1, h2] = hashToPair(id);
        this.#setBit(h1 & this.#mask);
        this.#setBit((h1 + h2) & this.#mask);
    }

    /**
     * Tests whether an identifier may be present.
     *
     * @param id - Identifier value.
     * @returns True when the id may be present.
     */
    public mayHave(id: bigint): boolean {
        const [h1, h2] = hashToPair(id);
        return this.#testBit(h1 & this.#mask) && this.#testBit((h1 + h2) & this.#mask);
    }

    /**
     * Clears all bits in the filter.
     */
    public clear(): void {
        this.#bits.fill(0);
    }

    #setBit(bitIndex: number): void {
        const word = bitIndex >>> WORD_SHIFT;
        const mask = 1 << (bitIndex & WORD_MASK);
        this.#bits[word] |= mask;
    }

    #testBit(bitIndex: number): boolean {
        const word = bitIndex >>> WORD_SHIFT;
        const mask = 1 << (bitIndex & WORD_MASK);
        return (this.#bits[word] & mask) !== 0;
    }
}

