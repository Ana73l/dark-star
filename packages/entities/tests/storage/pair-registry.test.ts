import { describe, expect, it } from 'vitest';

import { ANY_ID, ComponentRegistry, PairRegistry, WILDCARD_ID, createId, createPair, tag } from '@dark-star/entities';

import { PairTargetIndex } from '../../src/storage/component/pair-target-index';

describe('PairRegistry and PairTargetIndex', () => {
	it('registerTargetPair ignores wildcard/any and registered component ids', () => {
		const components = new ComponentRegistry();
		const registry = new PairRegistry(components);

		const relationId = createId(1, 0);
		const targetComponentId = createId(2, 0);
		components.register(tag(), targetComponentId);

		const pairId = createPair(relationId, targetComponentId);
		registry.registerTargetPair(pairId, targetComponentId);
		registry.registerTargetPair(createPair(relationId, WILDCARD_ID), WILDCARD_ID);
		registry.registerTargetPair(createPair(relationId, ANY_ID), ANY_ID);
		registry.removePairsForTarget(targetComponentId, () => {
			throw new Error('Should not remove component-id targets');
		});
	});

	it('removes pairs targeting entities', () => {
		const components = new ComponentRegistry();
		const registry = new PairRegistry(components);

		const relationId = createId(1, 0);
		const targetEntityId = createId(5, 0);
		const pairA = createPair(relationId, targetEntityId);
		const pairB = createPair(createId(2, 0), targetEntityId);
		registry.registerTargetPair(pairA, targetEntityId);
		registry.registerTargetPair(pairB, targetEntityId);

		const removed: bigint[] = [];
		registry.removePairsForTarget(targetEntityId, (id) => {
			removed.push(id);
		});

		const sortBigInt = (a: bigint, b: bigint): number => (a < b ? -1 : a > b ? 1 : 0);
		expect(removed.sort(sortBigInt)).toEqual([pairA, pairB].sort(sortBigInt));
	});

	it('PairTargetIndex registers, iterates, and removes pairs', () => {
		const index = new PairTargetIndex();
		const relationId = createId(1, 0);
		const targetId = createId(100, 0);
		const pairId = createPair(relationId, targetId);
		index.registerPair(pairId);

		const pairs: bigint[] = [];
		index.forEachPair(100, (id) => {
			pairs.push(id);
		});
		expect(pairs).toEqual([pairId]);

		let removed: bigint | null = null;
		index.removeTarget(100, (id) => {
			removed = id;
		});
		expect(removed).toBe(pairId);

		const after: bigint[] = [];
		index.forEachPair(100, (id) => {
			after.push(id);
		});
		expect(after).toEqual([]);
	});

	it('PairTargetIndex ignores out-of-range targets', () => {
		const index = new PairTargetIndex(2, 2);
		expect(() => {
			index.forEachPair(999, () => {});
		}).not.toThrow();
		expect(() => {
			index.removeTarget(999, () => {});
		}).not.toThrow();
	});

	it('PairTargetIndex grows capacities and reuses free nodes', () => {
		const index = new PairTargetIndex(1, 1);
		const relationId = createId(1, 0);

		const first = createPair(relationId, createId(1, 0));
		index.registerPair(first);
		index.removeTarget(1, () => {});

		const second = createPair(relationId, createId(2, 0));
		index.registerPair(second);

		const collected: bigint[] = [];
		index.forEachPair(2, (id) => {
			collected.push(id);
		});
		expect(collected).toEqual([second]);
	});

	it('PairTargetIndex dispose resets state', () => {
		const index = new PairTargetIndex();
		const relationId = createId(1, 0);
		index.registerPair(createPair(relationId, createId(10, 0)));
		index.dispose();

		const after: bigint[] = [];
		index.forEachPair(10, (id) => {
			after.push(id);
		});
		expect(after).toEqual([]);
	});

	it('keeps target lists intact when growing the live pair storage', () => {
		const index = new PairTargetIndex(1, 1);
		const first = createPair(createId(1, 0), createId(10, 0));
		const second = createPair(createId(2, 0), createId(10, 0));
		const unrelated = createPair(createId(1, 0), createId(11, 0));
		index.registerPair(first);
		index.registerPair(second);
		index.registerPair(unrelated);

		const removed: bigint[] = [];
		index.removeTarget(10, (id) => removed.push(id));
		expect(removed).toHaveLength(2);
		expect(new Set(removed)).toEqual(new Set([first, second]));
		index.forEachPair(10, () => { throw new Error('Removed target still has pairs'); });

		const remaining: bigint[] = [];
		index.forEachPair(11, (id) => remaining.push(id));
		expect(remaining).toEqual([unrelated]);
	});
});
