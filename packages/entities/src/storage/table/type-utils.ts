import { NIL_ID } from '../../id';
import type { Id } from '../../id';
/**
 * @internal
 *
 * Sorts ids ascending and removes duplicates and NIL entries.
 *
 * @param ids - Ids to sort and de-duplicate.
 * @returns Sorted unique ids.
 */
export const toSortedUniqueIds = (ids: ArrayLike<Id>): BigUint64Array => {
    const sorted = Array.from(ids).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
    const unique: bigint[] = [];
    let previous: bigint | undefined;

    for (let i = 0; i < sorted.length; i++) {
        const current = sorted[i];

        if (current !== NIL_ID && (!previous || current !== previous)) {
            unique.push(current);
        }

        previous = current;
    }

    return BigUint64Array.from(unique);
};

