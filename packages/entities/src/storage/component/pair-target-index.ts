import type { ComponentId } from '../../component';
import { getPairTargetIndex } from '../../id';
/**
 * @internal
 *
 * Sentinel used for empty indices.
 */
const EMPTY_INDEX = -1;
/**
 * @internal
 *
 * Default initial capacity for target buckets.
 */
const DEFAULT_TARGET_CAPACITY = 1024;
/**
 * @internal
 *
 * Default initial capacity for pair nodes.
 */
const DEFAULT_PAIR_CAPACITY = 64;

/**
 * @internal
 *
 * Index of pair ids by target entity index.
 */
export class PairTargetIndex {
    /**
     * @private
     *
     * Head indices for each target bucket.
     */
    #heads: Int32Array;
    /**
     * @private
     *
     * Next pointers for pair nodes.
     */
    #next: Int32Array;
    /**
     * @private
     *
     * Pair ids stored by node index.
     */
    #pairs: BigUint64Array;
    /**
     * @private
     *
     * Number of allocated pair nodes.
     */
    #count: number = 0;
    /**
     * @private
     *
     * Mapping of pair id to node index for quick lookup.
     */
    #pairNodeById: Map<ComponentId, number> = new Map();
    /**
     * @private
     *
     * Head of the free list for reusable nodes.
     */
    #freeHead: number = EMPTY_INDEX;

    /**
     * Creates a pair target index.
     *
     * @param targetCapacity - Initial target capacity.
     * @param pairCapacity - Initial pair capacity.
     */
    constructor(targetCapacity: number = DEFAULT_TARGET_CAPACITY, pairCapacity: number = DEFAULT_PAIR_CAPACITY) {
        const headSize = Math.max(1, targetCapacity);
        const pairSize = Math.max(1, pairCapacity);

        this.#heads = new Int32Array(headSize);
        this.#heads.fill(EMPTY_INDEX);
        this.#next = new Int32Array(pairSize);
        this.#next.fill(EMPTY_INDEX);
        this.#pairs = new BigUint64Array(pairSize);
    }

    /**
     * Registers a pair id for lookup by target index.
     *
     * @param pairId - Pair id created from relation and target ids.
     * @returns void
     */
    public registerPair(pairId: ComponentId): void {
        if (this.#pairNodeById.has(pairId)) {
            return;
        }

        const targetIndex = getPairTargetIndex(pairId);
        this.#ensureTargetCapacity(targetIndex);

        let nodeIndex = this.#freeHead;
        if (nodeIndex !== EMPTY_INDEX) {
            this.#freeHead = this.#next[nodeIndex];
        } else {
            this.#ensurePairCapacity(this.#count + 1);
            nodeIndex = this.#count;
            this.#count++;
        }

        this.#pairs[nodeIndex] = pairId;
        this.#next[nodeIndex] = this.#heads[targetIndex];
        this.#heads[targetIndex] = nodeIndex;

        this.#pairNodeById.set(pairId, nodeIndex);
    }

	/**
	 * Tests whether the target has any indexed relationship pairs.
	 *
	 * @param targetIndex - Low index portion of the relationship target ID.
	 * @returns True when the target's pair list is nonempty.
	 */
	public hasTarget(targetIndex: number): boolean {
		return targetIndex >= 0 && targetIndex < this.#heads.length && this.#heads[targetIndex] !== EMPTY_INDEX;
	}

    /**
     * Enumerates all pair ids targeting the given index.
     *
     * @param targetIndex - Target entity index.
     * @param callback - Invoked for each pair id in the index.
     * @returns void
     */
    public forEachPair(targetIndex: number, callback: (pairId: ComponentId) => void): void {
        if (targetIndex < 0 || targetIndex >= this.#heads.length) {
            return;
        }

        for (let nodeIndex = this.#heads[targetIndex]; nodeIndex !== EMPTY_INDEX; nodeIndex = this.#next[nodeIndex]) {
            callback(this.#pairs[nodeIndex]);
        }
    }

    /**
     * Removes all pairs targeting the given index.
     *
     * @param targetIndex - Target entity index.
     * @param callback - Invoked for each removed pair id.
     * @returns void
     */
    public removeTarget(targetIndex: number, callback: (pairId: ComponentId) => void): void {
        if (targetIndex < 0 || targetIndex >= this.#heads.length) {
            return;
        }

        let nodeIndex = this.#heads[targetIndex];
        if (nodeIndex === EMPTY_INDEX) {
            return;
        }

        this.#heads[targetIndex] = EMPTY_INDEX;

        while (nodeIndex !== EMPTY_INDEX) {
            const nextIndex = this.#next[nodeIndex];
            const pairId = this.#pairs[nodeIndex];

            callback(pairId);
            this.#pairNodeById.delete(pairId);

            this.#next[nodeIndex] = this.#freeHead;
            this.#freeHead = nodeIndex;
            nodeIndex = nextIndex;
        }
    }

    /**
     * Clears all pairs and indices.
     *
     * @returns void
     */
    public dispose(): void {
        this.#heads.fill(EMPTY_INDEX);
        this.#next.fill(EMPTY_INDEX);
        this.#count = 0;
        this.#pairNodeById.clear();
        this.#freeHead = EMPTY_INDEX;
    }

    /**
     * @private
     *
     * Ensures the target bucket array can index the given target.
     *
     * @param targetIndex - Target entity index.
     * @returns void
     */
    #ensureTargetCapacity(targetIndex: number): void {
        if (targetIndex < this.#heads.length) {
            return;
        }

        let nextSize = this.#heads.length;
        while (targetIndex >= nextSize) {
            nextSize *= 2;
        }

        const nextHeads = new Int32Array(nextSize);
        nextHeads.fill(EMPTY_INDEX);
        nextHeads.set(this.#heads);
        this.#heads = nextHeads;
    }

    /**
     * @private
     *
     * Ensures the pair node arrays can hold the required number of nodes.
     *
     * @param required - Required node count.
     * @returns void
     */
    #ensurePairCapacity(required: number): void {
        if (required <= this.#pairs.length) {
            return;
        }

        let nextSize = this.#pairs.length;
        while (required > nextSize) {
            nextSize *= 2;
        }

        const nextPairs = new BigUint64Array(nextSize);
        nextPairs.set(this.#pairs);

        const nextNext = new Int32Array(nextSize);
        nextNext.fill(EMPTY_INDEX);
        nextNext.set(this.#next);

        this.#pairs = nextPairs;
        this.#next = nextNext;
    }
}

