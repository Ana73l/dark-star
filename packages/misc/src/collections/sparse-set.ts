const EMPTY_INDEX = -1;

/**
 * Sparse set with O(1) add, remove, and contains.
 *
 * Stores ids in a dense array with a sparse index for fast lookup.
 *
 * @example
 * ```ts
 * const set = new SparseSet();
 * set.add(42);
 * set.has(42); // true
 * ```
 */
export class SparseSet {
    #dense: Uint32Array;
    #sparse: Int32Array;
    #size: number = 0;

    constructor(denseCapacity: number = 0, sparseCapacity: number = 0) {
        const denseSize = Math.max(0, Math.floor(denseCapacity));
        const sparseSize = Math.max(1, Math.floor(sparseCapacity));

        this.#dense = denseSize > 0 ? new Uint32Array(denseSize) : new Uint32Array(0);
        this.#sparse = new Int32Array(sparseSize);
        this.#sparse.fill(EMPTY_INDEX);
    }

    public get size(): number {
        return this.#size;
    }

    /**
     * Checks whether an id exists in the set.
     *
     * @param id - Identifier to check.
     */
    public has(id: number): boolean {
        const index = this.indexOf(id);
        return index !== EMPTY_INDEX;
    }

    /**
     * Returns the dense index for an id, or -1 when not present.
     *
     * @param id - Identifier to locate.
     */
    public indexOf(id: number): number {
        if (id < 0 || id >= this.#sparse.length) {
            return EMPTY_INDEX;
        }

        const denseIndex = this.#sparse[id];
        if (denseIndex < 0 || denseIndex >= this.#size) {
            return EMPTY_INDEX;
        }

        return this.#dense[denseIndex] === id ? denseIndex : EMPTY_INDEX;
    }

    public getAt(index: number): number {
        if (index < 0 || index >= this.#size) {
            return EMPTY_INDEX;
        }

        return this.#dense[index];
    }

    /**
     * Adds an id to the set.
     *
     * @param id - Identifier to add.
     * @returns Dense index of the id.
     */
    public add(id: number): number {
        const existing = this.indexOf(id);
        if (existing !== EMPTY_INDEX) {
            return existing;
        }

        this.#ensureSparseCapacity(id);
        this.#ensureDenseCapacity(this.#size + 1);

        const index = this.#size;
        this.#dense[index] = id;
        this.#sparse[id] = index;
        this.#size++;

        return index;
    }

    /**
     * Removes an id from the set.
     *
     * @param id - Identifier to remove.
     * @returns Dense index that was removed, or -1 when missing.
     */
    public remove(id: number): number {
        const index = this.indexOf(id);
        if (index === EMPTY_INDEX) {
            return EMPTY_INDEX;
        }

        this.removeAt(index);

        return index;
    }

    /**
     * Removes the entry at a dense index.
     *
     * @param index - Dense index to remove.
     * @returns Removed identifier, or -1 when index is invalid.
     */
    public removeAt(index: number): number {
        if (index < 0 || index >= this.#size) {
            return EMPTY_INDEX;
        }

        const lastIndex = this.#size - 1;
        const removedId = this.#dense[index];

        if (index !== lastIndex) {
            const lastId = this.#dense[lastIndex];
            this.#dense[index] = lastId;
            this.#sparse[lastId] = index;
        }

        this.#size--;

        return removedId;
    }

    /**
     * Clears the set.
     */
    public clear(): void {
        this.#size = 0;
    }

    /**
     * Iterates dense ids with their dense indices.
     *
     * @param callback - Invoked with id and dense index.
     */
    public forEach(callback: (id: number, index: number) => void): void {
        for (let i = 0; i < this.#size; i++) {
            callback(this.#dense[i], i);
        }
    }

    #ensureDenseCapacity(required: number): void {
        if (required <= this.#dense.length) {
            return;
        }

        let nextSize = Math.max(1, this.#dense.length);
        while (required > nextSize) {
            nextSize *= 2;
        }

        const next = new Uint32Array(nextSize);
        next.set(this.#dense);
        this.#dense = next;
    }

    #ensureSparseCapacity(id: number): void {
        if (id < this.#sparse.length) {
            return;
        }

        let nextSize = Math.max(1, this.#sparse.length);
        while (id >= nextSize) {
            nextSize *= 2;
        }

        const next = new Int32Array(nextSize);
        next.fill(EMPTY_INDEX);
        next.set(this.#sparse);
        this.#sparse = next;
    }
}

