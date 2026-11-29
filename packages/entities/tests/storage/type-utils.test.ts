import { describe, expect, it } from 'vitest';

import { NIL_ID, createId } from '@dark-star/entities';

import { toSortedUniqueIds } from '../../src/storage/table/type-utils';

describe('type utils', () => {
	it('toSortedUniqueIds removes NIL_ID and de-duplicates', () => {
		const ids = [createId(2, 0), NIL_ID, createId(1, 0), createId(2, 1), createId(1, 0)];
		const sorted = toSortedUniqueIds(ids);
		expect(Array.from(sorted)).toEqual([createId(1, 0), createId(2, 0), createId(2, 1)]);
	});

	it('toSortedUniqueIds handles empty and sorted input', () => {
		expect(Array.from(toSortedUniqueIds([]))).toEqual([]);
		const input = [createId(1, 0), createId(2, 0)];
		const sorted = toSortedUniqueIds(input);
		expect(Array.from(sorted)).toEqual(input);
	});
});
