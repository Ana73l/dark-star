import { describe, expect, it } from 'vitest';

import { Entity, component, singleton } from '@dark-star/entities';
import { f32 } from '@dark-star/schema';

import { read, write } from '../../src/access';
import { entityLookup } from '../../src/entity-lookup';
import { query } from '../../src/query/query-builder';
import { system, System } from '../../src/system/system';
import { World } from '../../src/world/world';

describe('System', () => {
	it('validates interval and rate inputs', () => {
		const sys = system([], () => undefined);
		expect(() => sys.interval(-1)).toThrow();
		expect(() => sys.rate(0)).toThrow();
		expect(sys.interval(0).intervalSeconds).toBe(0);
		expect(sys.rate(2).tickRate).toBe(2);
	});

	it('enforces before/after constraints', () => {
		const a = system([], () => undefined);
		const b = system([], () => undefined);

		a.before(b);
		expect(() => a.after(b)).toThrow();
	});

	it('forces main thread execution when requested', () => {
		const sys = new System([World], () => undefined);
		expect(sys.canRunInWorker).toBe(false);
		sys.forceOnMainThread();
		expect(sys.canRunInWorker).toBe(false);
	});
});

describe('QuerySystem.parallel', () => {
	it('runs nested query and lookup writers as single pooled jobs', () => {
		const Position = component({ x: f32 });
		const outer = query().select(Entity);
		const writer = query().with(Position).select(write(Position));
		const lookup = entityLookup(write(Position));

		const querySystem = outer.system([writer], () => {}).parallel();
		const lookupSystem = outer.system([lookup], () => {}).parallel();

		expect(querySystem.isParallel).toBe(false);
		expect(lookupSystem.isParallel).toBe(false);
		expect(querySystem.canRunInWorker).toBe(true);
		expect(lookupSystem.canRunInWorker).toBe(true);
	});

	it('compares shared readers against the primary shard writes', () => {
		const Position = component({ x: f32 });
		const Velocity = component({ x: f32 });
		const outer = query().with(Position).select(write(Position));
		const reader = query().with(Position).select(read(Position));
		const lookup = entityLookup(read(Position));
		const independent = entityLookup(read(Velocity));

		expect(outer.system([reader], () => {}).parallel().isParallel).toBe(false);
		expect(outer.system([lookup], () => {}).parallel().isParallel).toBe(false);
		expect(outer.system([independent], () => {}).parallel().isParallel).toBe(true);
		expect(reader.system([lookup], () => {}).parallel().isParallel).toBe(true);
	});

	it('falls back when a shard can write a singleton read by every shard', () => {
		const Position = component({ x: f32 });
		const Score = singleton({ value: f32 });
		const outer = query().withAny(Position, Score).select(write(Score));

		expect(outer.system([read(Score)], () => {}).parallel().isParallel).toBe(false);
	});
});
