import { describe, expect, it } from 'vitest';

import { f32 } from '@dark-star/schema';
import { Registry, component, relationship, singleton, tag } from '@dark-star/entities';

import { AccessType, isAccess, read, write } from '../../src/access';
import { event } from '../../src/event';
import { entityLookup } from '../../src/entity-lookup';
import { query } from '../../src/query/query-builder';
import { QueryResult } from '../../src/query/query-result';
import { resource } from '../../src/resource';
import { resolveParams } from '../../src/system/resolve-params';
import { buildExecutionOrder, buildExecutionStages } from '../../src/system/system-schedule';
import { system } from '../../src/system/system';
import { MainCommandBuffer } from '../../src/commands/command-buffer';

const collectTableSets = (systems: any[], world: any) => {
	const sets: Array<ReadonlySet<number> | null> = new Array(systems.length);

	for (let i = 0; i < systems.length; i++) {
		const params = resolveParams(systems[i].params, world);
		let combined: Set<number> | null = null;

		for (let j = 0; j < params.length; j++) {
			const param = params[j];
			if (!(param instanceof QueryResult)) {
				continue;
			}

			const tableIds = param.query.tableIds;
			if (!combined) {
				combined = new Set(tableIds);
			} else {
				for (const tableId of tableIds) {
					combined.add(tableId);
				}
			}
		}

		sets[i] = combined;
	}

	return sets;
};

describe('buildExecutionStages', () => {
	it('allows concurrent resource readers and separates writers', () => {
		const Config = resource(() => ({ scale: 2 }));
		const Grid = resource([Config], (config) => ({ scale: config.scale }));
		const reader = system([read(Grid)], () => undefined);
		const otherReader = system([read(Grid)], () => undefined);
		const writer = system([write(Grid)], () => undefined);
		const bareWriter = system([Grid], () => undefined);
		const changeConfig = system([write(Config)], () => undefined);

		expect(buildExecutionStages([reader, otherReader, writer, bareWriter, changeConfig])).toEqual([[0, 1, 4], [2], [3]]);
	});

	it('adds resource conflicts for aliased storage while preserving default access rules', () => {
		const Grid = resource(() => ({ cells: [] as number[] }));
		const Alias = resource([Grid], (grid) => grid, {
			conflictsWith(other, access) {
				if (isAccess(other)) {
					return other.target === Grid && (access === AccessType.Write || other.access === AccessType.Write);
				}

				return other === Grid;
			}
		});
		const reader = system([read(Grid)], () => undefined);
		const aliasReader = system([read(Alias)], () => undefined);
		const aliasWriter = system([write(Alias)], () => undefined);

		expect(buildExecutionStages([reader, aliasWriter])).toEqual([[0], [1]]);
		expect(buildExecutionStages([reader, aliasReader, aliasWriter])).toEqual([[0, 1], [2]]);
	});

	it('keeps event writers separate from readers and lets readers share a stage', () => {
		const Hit = event({ amount: f32 });
		const writer = system([write(Hit)], () => undefined);
		const reader = system([read(Hit)], () => undefined).after(writer);
		const otherReader = system([read(Hit)], () => undefined).after(writer);

		expect(buildExecutionStages([writer, reader, otherReader])).toEqual([[0], [1, 2]]);
		expect(buildExecutionStages([writer, system([read(Hit)], () => undefined)])).toEqual([[0], [1]]);
	});

	it('schedules an entity lookup against the same storage as a query', () => {
		const Position = component({ x: f32 });
		const selected = query().with(Position);
		const queryWriter = selected.select(write(Position)).system(() => {});
		const queryReader = selected.select(read(Position)).system(() => {});
		const lookupWriter = system([entityLookup(write(Position))], () => {});
		const lookupReader = system([entityLookup(read(Position))], () => {});
		const options = { tableSets: [new Set([1]), new Set([2])] };

		expect(buildExecutionStages([queryWriter, lookupReader], options)).toEqual([[0], [1]]);
		expect(buildExecutionStages([lookupWriter, queryReader], options)).toEqual([[0], [1]]);
		expect(buildExecutionStages([queryReader, lookupReader], options)).toEqual([[0, 1]]);
	});

	it('compares data pair access by relationship and target', () => {
		const Weight = relationship({ value: f32 });
		const A = tag();
		const B = tag();
		const registry = new Registry();

		try {
			registry.registerComponent(Weight);
			const targetId = registry.registerComponent(A);
			registry.registerComponent(B);
			const writePair = Weight(A);
			const sameTarget = Weight(A);
			const numericTarget = Weight(targetId);
			const differentTarget = Weight(B);
			const writer = query().with(writePair).select(write(writePair)).system(() => {});
			const reader = query().with(sameTarget).select(read(sameTarget)).system(() => {});
			const numericReader = system([entityLookup(read(numericTarget))], () => {});
			const differentReader = query().with(differentTarget).select(read(differentTarget)).system(() => {});

			expect(registry.resolveComponentId(writePair)).toBe(registry.resolveComponentId(numericTarget));
			expect(buildExecutionStages([writer, reader])).toEqual([[0], [1]]);
			expect(buildExecutionStages([numericReader, writer])).toEqual([[0], [1]]);
			expect(buildExecutionStages([writer, differentReader])).toEqual([[0, 1]]);
		} finally {
			registry.dispose();
		}
	});

	it('checks singleton access against queries and lookups', () => {
		const Score = singleton({ value: f32 });
		const writer = query().with(Score).select(write(Score)).system(() => {});
		const reader = system([read(Score)], () => {});
		const lookupReader = system([entityLookup(read(Score))], () => {});
		const singletonWriter = system([write(Score)], () => {});

		expect(buildExecutionStages([writer, reader])).toEqual([[0], [1]]);
		expect(buildExecutionStages([lookupReader, singletonWriter])).toEqual([[0], [1]]);
	});

	it('coalesces disjoint query systems into a shared stage', () => {
		const registry = new Registry();
		const commands = new MainCommandBuffer(registry);
		const world = { registry, queries: registry.queries, commands };

		const Position = component({ x: f32 });
		const TagA = tag();
		const TagB = tag();

		registry.registerComponent(Position);
		registry.registerComponent(TagA);
		registry.registerComponent(TagB);

		const entityA = registry.createEntity([Position, TagA]);
		registry.setComponent(entityA, Position, { x: 1 });

		const entityB = registry.createEntity([Position, TagB]);
		registry.setComponent(entityB, Position, { x: 2 });

		const selectorA = query().with(Position, TagA).select(Position);
		const selectorB = query().with(Position, TagB).select(Position);

		const systemA = selectorA.system(() => undefined);
		const systemB = selectorB.system(() => undefined);

		const tableSets = collectTableSets([systemA, systemB], world);
		const stages = buildExecutionStages([systemA, systemB], { tableSets });

		expect(stages.length).toBe(1);
		expect(stages[0].sort((a, b) => a - b)).toEqual([0, 1]);
	});

	it('splits overlapping query systems into separate stages', () => {
		const registry = new Registry();
		const commands = new MainCommandBuffer(registry);
		const world = { registry, queries: registry.queries, commands };

		const Position = component({ x: f32 });
		const TagA = tag();
		const TagB = tag();

		registry.registerComponent(Position);
		registry.registerComponent(TagA);
		registry.registerComponent(TagB);

		const entityA = registry.createEntity([Position, TagA]);
		registry.setComponent(entityA, Position, { x: 1 });

		const entityB = registry.createEntity([Position, TagB]);
		registry.setComponent(entityB, Position, { x: 2 });

		const selectorA = query().with(Position, TagA).select(Position);
		const selectorB = query().with(Position, TagB).select(Position);
		const selectorC = query().with(Position).select(Position);

		const systemA = selectorA.system(() => undefined);
		const systemB = selectorB.system(() => undefined);
		const systemC = selectorC.system(() => undefined);

		const tableSets = collectTableSets([systemA, systemB, systemC], world);
		const stages = buildExecutionStages([systemA, systemB, systemC], { tableSets });

		const stageWithC = stages.find((stage) => stage.includes(2));
		expect(stageWithC).toBeTruthy();
		expect(stageWithC!.length).toBe(1);
	});
});

describe('buildExecutionOrder', () => {
	it('resolves both directions of an ordering constraint within each world', () => {
		const shared = system([], () => undefined);
		const first = system([], () => undefined).before(shared);
		const last = system([], () => undefined).after(shared);
		const systems = [last, shared, first];

		expect(buildExecutionOrder(systems)).toEqual([2, 1, 0]);
		expect(buildExecutionStages(systems)).toEqual([[2], [1], [0]]);
		expect(buildExecutionStages([first, last])).toEqual([[0, 1]]);

		shared.after(first).before(last);
		expect(buildExecutionOrder(systems)).toEqual([2, 1, 0]);
		expect(buildExecutionStages(systems)).toEqual([[2], [1], [0]]);
	});

	it('throws on dependency cycles', () => {
		const Position = component({ x: f32 });
		const selector = query().with(Position).select(Position);
		const systemA = selector.system(() => undefined);
		const systemB = selector.system(() => undefined);
		const systemC = selector.system(() => undefined);

		systemA.before(systemB);
		systemB.before(systemC);
		systemC.before(systemA);

		expect(() => buildExecutionOrder([systemA, systemB, systemC])).toThrow();
	});
});
