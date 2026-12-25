import { describe, expect, it } from 'vitest';

import { Entity, component, singleton } from '@dark-star/entities';
import { f32 } from '@dark-star/schema';

import { read, write } from '../../src/access';
import { entityLookup } from '../../src/entity-lookup';
import { query } from '../../src/query/query-builder';
import { system, System } from '../../src/system/system';
import { World } from '../../src/world/world';

describe('System', () => {
	it('patches system metadata and preserves fluent scheduling configuration', () => {
		const update = system([], () => undefined);
		expect(update.name).toBeUndefined();
		expect(update.displayName).toBeUndefined();
		expect(update.description).toBeUndefined();
		expect(update.meta({ name: 'update', displayName: 'Update' }).rate(3)).toBe(update);
		update.meta({ description: 'Updates the simulation.' });
		expect(update.name).toBe('update');
		expect(update.displayName).toBe('Update');
		expect(update.description).toBe('Updates the simulation.');
		expect(update.tickRate).toBe(3);
		expect(() => update.meta({ name: '' })).toThrow('System name must be a non-blank string');
		expect(update.name).toBe('update');
		update.meta({ description: undefined });
		expect(update.description).toBeUndefined();

		const move = query().select(Entity).system(() => undefined);
		expect(move.meta({ name: 'move', description: 'Moves entities.' }).parallel().after(update)).toBe(move);
		expect(move.name).toBe('move');
		expect(move.description).toBe('Moves entities.');
		expect(move.isParallel).toBe(true);
		expect(move.afterSystems.has(update)).toBe(true);
	});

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
		expect(() => b.before(a)).toThrow();
	});

	it('keeps ordering declarations on the system that made them', () => {
		const shared = system([], () => undefined);
		const first = system([], () => undefined).before(shared);
		const last = system([], () => undefined).after(shared);

		expect(first.beforeSystems.has(shared)).toBe(true);
		expect(last.afterSystems.has(shared)).toBe(true);
		expect(shared.beforeSystems.size).toBe(0);
		expect(shared.afterSystems.size).toBe(0);
		expect(() => shared.after(last)).toThrow();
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
