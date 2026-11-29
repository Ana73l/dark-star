import type { TypedArray } from '../types';

import { SparseSet } from './sparse-set';

/**
 * Dense map backed by a sparse set of numeric keys.
 *
 * Stores keys in a compact dense list while preserving O(1) lookup and delete.
 *
 * @example
 * ```ts
 * const map = new DenseMap<string>();
 * map.set(7, 'value');
 * map.get(7); // 'value'
 * ```
 */
export class DenseMap<T> {
    #keys: SparseSet;
    #values: T[] = [];

    constructor(initialCapacity: number = 0) {
        this.#keys = new SparseSet(initialCapacity, initialCapacity);
    }

    /**
     * Number of stored entries.
     */
    public get size(): number {
        return this.#keys.size;
    }

    /**
     * Checks whether the key exists.
     *
     * @param id - Numeric key.
     */
    public has(id: number): boolean {
        return this.#keys.has(id);
    }

    /**
     * Gets a value by key.
     *
     * @param id - Numeric key.
     */
    public get(id: number): T | undefined {
        const index = this.#keys.indexOf(id);
        if (index < 0) {
            return undefined;
        }

        return this.#values[index];
    }

    /**
     * Sets a value for a key.
     *
     * @param id - Numeric key.
     * @param value - Value to store.
     */
    public set(id: number, value: T): this {
        const index = this.#keys.add(id);
        this.#values[index] = value;

        return this;
    }

    /**
     * Deletes a key from the map.
     *
     * @param id - Numeric key.
     * @returns True when a value was removed.
     */
    public delete(id: number): boolean {
        const index = this.#keys.indexOf(id);
        if (index < 0) {
            return false;
        }

        const lastIndex = this.#keys.size - 1;
        const lastValue = this.#values[lastIndex];

        this.#keys.removeAt(index);

        if (index !== lastIndex) {
            this.#values[index] = lastValue;
        }

        this.#values.length = this.#keys.size;

        return true;
    }

    /**
     * Clears all entries.
     */
    public clear(): void {
        this.#keys.clear();
        this.#values.length = 0;
    }

    /**
     * Iterates all entries.
     *
     * @param callback - Invoked with value and key.
     */
    public forEach(callback: (value: T, key: number) => void): void {
        this.#keys.forEach((id, index) => {
            callback(this.#values[index], id);
        });
    }

    /**
     * Returns an iterator for keys.
     */
    public keys(): IterableIterator<number> {
        const keys = this.#keys;
        let index = 0;

        return {
            next(): IteratorResult<number> {
                if (index >= keys.size) {
                    return { value: undefined, done: true };
                }

                const value = keys.getAt(index);
                index++;

                return { value, done: false };
            },
            [Symbol.iterator](): IterableIterator<number> {
                return this;
            }
        };
    }
}

type NumericValue<TArray extends TypedArray> =
    TArray extends BigInt64Array | BigUint64Array ? bigint : number;

/**
 * Dense map backed by a typed array for numeric values.
 *
 * @example
 * ```ts
 * const map = new DenseMapNumeric(Int16Array);
 * map.set(1, 123);
 * map.get(1); // 123
 * ```
 */
export class DenseMapNumeric<TArray extends TypedArray> {
    #keys: SparseSet;
    #values: TArray;
    #ctor: { new (length: number): TArray };

    constructor(arrayCtor: { new (length: number): TArray }, initialCapacity: number = 0) {
        const capacity = Math.max(0, Math.floor(initialCapacity));
        this.#ctor = arrayCtor;
        this.#keys = new SparseSet(capacity, capacity);
        this.#values = capacity > 0 ? new arrayCtor(capacity) : new arrayCtor(0);
    }

    /**
     * Number of stored entries.
     */
    public get size(): number {
        return this.#keys.size;
    }

    /**
     * Checks whether the key exists.
     *
     * @param id - Numeric key.
     */
    public has(id: number): boolean {
        return this.#keys.has(id);
    }

    /**
     * Gets a numeric value by key.
     *
     * @param id - Numeric key.
     */
    public get(id: number): NumericValue<TArray> | undefined {
        const index = this.#keys.indexOf(id);
        if (index < 0) {
            return undefined;
        }

        return this.#values[index] as NumericValue<TArray>;
    }

    /**
     * Sets a numeric value for a key.
     *
     * @param id - Numeric key.
     * @param value - Numeric or bigint value.
     */
    public set(id: number, value: NumericValue<TArray>): this {
        const index = this.#keys.add(id);
        this.#ensureValueCapacity(this.#keys.size);
        this.#values[index] = value as any;

        return this;
    }

    /**
     * Deletes a key from the map.
     *
     * @param id - Numeric key.
     * @returns True when a value was removed.
     */
    public delete(id: number): boolean {
        const index = this.#keys.indexOf(id);
        if (index < 0) {
            return false;
        }

        const lastIndex = this.#keys.size - 1;
        const lastValue = this.#values[lastIndex];

        this.#keys.removeAt(index);

        if (index !== lastIndex) {
            this.#values[index] = lastValue;
        }

        return true;
    }

    /**
     * Clears all entries.
     */
    public clear(): void {
        this.#keys.clear();
    }

    /**
     * Iterates all entries.
     *
     * @param callback - Invoked with value and key.
     */
    public forEach(callback: (value: NumericValue<TArray>, key: number) => void): void {
        this.#keys.forEach((id, index) => {
            callback(this.#values[index] as NumericValue<TArray>, id);
        });
    }

    /**
     * Returns an iterator for keys.
     */
    public keys(): IterableIterator<number> {
        const keys = this.#keys;
        let index = 0;

        return {
            next(): IteratorResult<number> {
                if (index >= keys.size) {
                    return { value: undefined, done: true };
                }

                const value = keys.getAt(index);
                index++;

                return { value, done: false };
            },
            [Symbol.iterator](): IterableIterator<number> {
                return this;
            }
        };
    }

    #ensureValueCapacity(required: number): void {
        if (required <= this.#values.length) {
            return;
        }

        let nextSize = Math.max(1, this.#values.length);
        while (required > nextSize) {
            nextSize *= 2;
        }

        const next = new this.#ctor(nextSize);
        for (let i = 0; i < this.#values.length; i++) {
            next[i] = this.#values[i] as any;
        }
        this.#values = next;
    }
}

export class DenseMapInt16 extends DenseMapNumeric<Int16Array> {
    /**
     * Creates a DenseMapNumeric backed by Int16Array.
     *
     * @param initialCapacity - Initial key capacity.
     */
    constructor(initialCapacity: number = 0) {
        super(Int16Array, initialCapacity);
    }
}

export class DenseMapInt32 extends DenseMapNumeric<Int32Array> {
    /**
     * Creates a DenseMapNumeric backed by Int32Array.
     *
     * @param initialCapacity - Initial key capacity.
     */
    constructor(initialCapacity: number = 0) {
        super(Int32Array, initialCapacity);
    }
}

