/**
 * Opaque identifier used for entities, components, and pairs.
 *
 * @remarks
 * The identifier encodes an index and generation, and may represent a pair
 * when the pair flag is present. The representation is stable for comparison
 * and serialization, but is otherwise opaque.
 *
 * @example
 * ```ts
 * import { createId, getIndex, getGeneration } from '@dark-star/entities';
 *
 * const id = createId(42, 7);
 * getIndex(id); // 42
 * getGeneration(id); // 7
 * ```
 */
export type Id = bigint;

/**
 * Opaque identifier for an entity.
 */
export type EntityId = Id;

/**
 * @internal
 *
 * Bit width of the index portion.
 */
const ID_BITS = 32n;
/**
 * @internal
 *
 * Mask for the index portion.
 */
const ID_MASK = (1n << ID_BITS) - 1n;

/**
 * @internal
 *
 * Bit shift for the generation portion.
 */
const GENERATION_SHIFT = ID_BITS;
/**
 * @internal
 *
 * Bit width of the generation portion.
 */
const GENERATION_BITS = 16n;
/**
 * @internal
 *
 * Mask for the generation portion.
 */
const GENERATION_MASK = (1n << GENERATION_BITS) - 1n;

/**
 * @internal
 *
 * Bit width reserved for flags.
 */
const FLAG_BITS = 4n;
/**
 * @internal
 *
 * Bit shift for the flag region.
 */
const FLAG_SHIFT = 64n - FLAG_BITS;
/**
 * @internal
 *
 * Mask for the flag region.
 */
const FLAG_MASK = ((1n << FLAG_BITS) - 1n) << FLAG_SHIFT;

/**
 * @internal
 *
 * Flag bit used to mark pair ids.
 */
const PAIR_FLAG = 1n << FLAG_SHIFT;

/**
 * @internal
 *
 * Bit width of the relation index within pair ids.
 */
const RELATION_BITS = 32n - FLAG_BITS;
/**
 * @internal
 *
 * Bit shift for the relation index within pair ids.
 */
const RELATION_SHIFT = 32n;
/**
 * @internal
 *
 * Mask for the relation index portion.
 */
const RELATION_INDEX_MASK = (1n << RELATION_BITS) - 1n;

/**
 * @internal
 *
 * Mask for the target index portion in pair ids.
 */
const TARGET_MASK = ID_MASK;

/**
 * Reserved identifier that represents "no id".
 *
 * @example
 * ```ts
 * import { NIL_ID, isNil } from '@dark-star/entities';
 *
 * isNil(NIL_ID); // true
 * ```
 */
export const NIL_ID: 0n = 0n as const;

/**
 * Creates an identifier from an index and generation.
 *
 * @remarks
 * The generation component distinguishes recycled indices.
 * Values are normalized to the supported bit widths.
 *
 * @param index - Index portion of the id (typically assigned by an entity or component registry).
 * @param generation - Generation counter used to distinguish recycled indices.
 * @returns Encoded identifier.
 *
 * @example
 * ```ts
 * import { createId } from '@dark-star/entities';
 *
 * const id = createId(1, 0);
 * ```
 */
export const createId = (index: number, generation: number): Id => {
    const idx = BigInt(index >>> 0) & ID_MASK;
    const gen = BigInt(generation >>> 0) & GENERATION_MASK;

    return (gen << GENERATION_SHIFT) | idx;
};

/**
 * Reserved identifier that matches any relation or target in pair queries.
 *
 * @remarks
 * Intended for query composition and pair matching, not for registration.
 *
 * @example
 * ```ts
 * import { WILDCARD_ID } from '@dark-star/entities';
 * ```
 */
export const WILDCARD_ID: Id = createId(0xffff_ffff, 0);
/**
 * Reserved identifier that matches any relation or target in pair queries.
 *
 * @remarks
 * Intended for query composition and pair matching, not for registration.
 *
 * @example
 * ```ts
 * import { ANY_ID } from '@dark-star/entities';
 * ```
 */
export const ANY_ID: Id = createId(0xffff_fffe, 0);

/**
 * Extracts the index portion of an id.
 *
 * @param id - Identifier to inspect.
 * @returns Index portion of the id as an unsigned 32-bit number.
 */
export const getIndex = (id: Id): number => Number(id & ID_MASK) >>> 0;
/**
 * Extracts the generation portion of an id.
 *
 * @param id - Identifier to inspect.
 * @returns Generation portion of the id as an unsigned 16-bit number.
 */
export const getGeneration = (id: Id): number => Number((id >> GENERATION_SHIFT) & GENERATION_MASK) >>> 0;

/**
 * Returns a sorted, de-duplicated copy of an id array.
 *
 * @param ids - Collection of ids to sort and de-duplicate.
 * @returns Sorted ids without duplicates, preserving bigint ordering.
 */
export const sortUniqueIds = (ids: Id[]): Id[] => Array.from(new Set(ids)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/**
 * Returns true when the id is {@link NIL_ID}.
 *
 * @param id - Identifier to check.
 * @returns True when the id is nil.
 */
export const isNil = (id: Id): boolean => id === NIL_ID;
/**
 * Returns true when the id is {@link WILDCARD_ID}.
 *
 * @param id - Identifier to check.
 * @returns True when the id is the wildcard id.
 */
export const isWildcard = (id: Id): boolean => id === WILDCARD_ID;
/**
 * Returns true when the id is {@link ANY_ID}.
 *
 * @param id - Identifier to check.
 * @returns True when the id is the any id.
 */
export const isAny = (id: Id): boolean => id === ANY_ID;
/**
 * Returns true when the id represents a pair.
 *
 * @param id - Identifier to check.
 * @returns True when the id is a pair id.
 */
export const isPair = (id: Id): boolean => (id & PAIR_FLAG) !== 0n;

/**
 * Creates a pair id from a relation id and a target id.
 *
 * @remarks
 * Pair ids encode the relation and target indices and ignore their generation bits.
 *
 * @param relation - Relation identifier (component id or entity id).
 * @param target - Target identifier (component id or entity id).
 * @returns Encoded pair id.
 *
 * @example
 * ```ts
 * import { createPair, createId } from '@dark-star/entities';
 *
 * const relation = createId(10, 0);
 * const target = createId(20, 0);
 * const pair = createPair(relation, target);
 * ```
 */
export const createPair = (relation: Id, target: Id): Id => {
	const relationIndex = BigInt(getIndex(relation)) & RELATION_INDEX_MASK;
	const targetIndex = BigInt(getIndex(target)) & TARGET_MASK;

	return PAIR_FLAG | (relationIndex << RELATION_SHIFT) | targetIndex;
};

/**
 * Extracts the relation index from a pair id.
 *
 * @param id - Pair id created by {@link createPair}.
 * @returns Relation index.
 */
export const getPairRelationIndex = (id: Id): number => Number((id >> RELATION_SHIFT) & RELATION_INDEX_MASK) >>> 0;

/**
 * Extracts the target index from a pair id.
 *
 * @param id - Pair id created by {@link createPair}.
 * @returns Target index.
 */
export const getPairTargetIndex = (id: Id): number => Number(id & TARGET_MASK) >>> 0;
