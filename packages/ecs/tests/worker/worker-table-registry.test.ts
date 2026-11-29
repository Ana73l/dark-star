import { describe, expect, it } from 'vitest';

import { f32 } from '@dark-star/schema';
import {
	ANY_ID,
	WILDCARD_ID,
	ComponentRegistry,
	createPair,
	relationship,
	component
} from '@dark-star/entities';

import { WorkerTableRegistry } from '../../src/worker/worker-table-registry';


describe('WorkerTableRegistry', () => {
	it('indexes wildcard pair entries when a table contains pairs', () => {
		const components = new ComponentRegistry();
		const tables = new WorkerTableRegistry(components);

		const Relation = relationship({ value: f32 });
		const Target = component({ x: f32 });
		const relationId = 10n;
		const targetId = 11n;
		components.register(Relation, relationId);
		components.register(Target, targetId);

		const pairId = createPair(relationId, targetId);
		components.registerPairDataComponent(pairId, Relation as any);

		tables.createTable({
			id: 1,
			type: new BigInt64Array([pairId]),
			columnLayout: [
				{ componentId: pairId, byteOffset: 0, dataComponentId: relationId }
			],
			pageCapacity: 4,
			pageBufferSize: 64
		});

		const wildcardPair = createPair(WILDCARD_ID, WILDCARD_ID);
		const anyPair = createPair(ANY_ID, ANY_ID);
		expect(tables.hasComponentInTable(wildcardPair, 1)).toBe(true);
		expect(tables.hasComponentInTable(anyPair, 1)).toBe(true);
	});

	it('throws when pair data component id is not registered', () => {
		const components = new ComponentRegistry();
		const tables = new WorkerTableRegistry(components);

		const Relation = relationship({ value: f32 });
		components.register(Relation, 20n);

		const pairId = createPair(20n, 30n);

		expect(() =>
			tables.createTable({
				id: 2,
				type: new BigInt64Array([pairId]),
				columnLayout: [
					{ componentId: pairId, byteOffset: 0, dataComponentId: 999n }
				],
				pageCapacity: 4,
				pageBufferSize: 64
			})
		).toThrow();
	});
});
