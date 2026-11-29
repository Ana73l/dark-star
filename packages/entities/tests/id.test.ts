import { describe, expect, it } from 'vitest';

import {
	ANY_ID,
	NIL_ID,
	WILDCARD_ID,
	createId,
	createPair,
	getGeneration,
	getIndex,
	getPairTargetIndex,
	getPairRelationIndex,
	isAny,
	isNil,
	isPair,
	isWildcard,
	sortUniqueIds
} from '@dark-star/entities';

describe('id helpers', () => {
	it('creates ids and round-trips index/generation', () => {
		expect(getIndex(createId(0, 0))).toBe(0);
		expect(getGeneration(createId(0, 0))).toBe(0);

		expect(getIndex(createId(1, 0))).toBe(1);
		expect(getGeneration(createId(1, 0))).toBe(0);

		expect(getIndex(createId(0, 1))).toBe(0);
		expect(getGeneration(createId(0, 1))).toBe(1);

		const maxIndex = 0xFFFF_FFFF;
		const maxGeneration = 0xFFFF;
		const maxId = createId(maxIndex, maxGeneration);
		expect(getIndex(maxId)).toBe(maxIndex);
		expect(getGeneration(maxId)).toBe(maxGeneration);

		const indices = [0, 1, 2, 0x1234_5678];
		const generations = [0, 1, 2, 0xABCD];
		for (const index of indices) {
			for (const generation of generations) {
				const id = createId(index, generation);
				expect(getIndex(id)).toBe(index >>> 0);
				expect(getGeneration(id)).toBe(generation >>> 0);
			}
		}
	});

	it('handles nil/any/wildcard checks', () => {
		expect(NIL_ID).toBe(0n);
		expect(isNil(NIL_ID)).toBe(true);
		expect(isNil(1n)).toBe(false);

		expect(WILDCARD_ID).not.toBe(NIL_ID);
		expect(ANY_ID).not.toBe(NIL_ID);
		expect(WILDCARD_ID).not.toBe(ANY_ID);

		expect(isWildcard(WILDCARD_ID)).toBe(true);
		expect(isWildcard(ANY_ID)).toBe(false);
		expect(isWildcard(NIL_ID)).toBe(false);

		expect(isAny(ANY_ID)).toBe(true);
		expect(isAny(WILDCARD_ID)).toBe(false);
		expect(isAny(NIL_ID)).toBe(false);
	});

	it('creates and decodes pair ids', () => {
		const relation = createId(12, 7);
		const object = createId(34, 9);
		const pair = createPair(relation, object);

		expect(isPair(pair)).toBe(true);
		expect(isPair(relation)).toBe(false);

		expect(getPairRelationIndex(pair)).toBe(getIndex(relation));
		expect(getPairTargetIndex(pair)).toBe(getIndex(object));
	});

	it('encodes wildcard/any in pair ids', () => {
		const pairWildcard = createPair(WILDCARD_ID, WILDCARD_ID);
		const pairAny = createPair(ANY_ID, ANY_ID);
		const relationMask = 0x0FFF_FFFF;

		expect(isPair(pairWildcard)).toBe(true);
		expect(isPair(pairAny)).toBe(true);
		expect(getPairRelationIndex(pairWildcard)).toBe(getIndex(WILDCARD_ID) & relationMask);
		expect(getPairTargetIndex(pairWildcard)).toBe(getIndex(WILDCARD_ID));
		expect(getPairRelationIndex(pairAny)).toBe(getIndex(ANY_ID) & relationMask);
		expect(getPairTargetIndex(pairAny)).toBe(getIndex(ANY_ID));
	});

	it('sorts and de-duplicates ids', () => {
		expect(sortUniqueIds([3n, 1n, 2n, 2n])).toEqual([1n, 2n, 3n]);
		expect(sortUniqueIds([])).toEqual([]);
		expect(sortUniqueIds([0n, 0n])).toEqual([0n]);
	});

	it('documents relation/object truncation behavior for pairs', () => {
		const largeRelation = createId(0xFFFF_FFFF, 0);
		const largeObject = createId(0xFFFF_FFFF, 0);
		const pair = createPair(largeRelation, largeObject);
		const relationMask = 0x0FFF_FFFF;
		expect(getPairRelationIndex(pair)).toBe(getIndex(largeRelation) & relationMask);
		expect(getPairTargetIndex(pair)).toBe(getIndex(largeObject));
	});
});
