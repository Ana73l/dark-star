import { describe, expect, it } from 'vitest';

import { f32 } from '@dark-star/schema';
import { Entity, component, tag } from '@dark-star/entities';

import { read, write } from '../../src/access';
import { query } from '../../src/query/query-builder';
import { QuerySelector } from '../../src/query/query-selector';

describe('QuerySelector', () => {
	it('requires at least one data component', () => {
		expect(() => new QuerySelector({ all: new Set(), some: new Set(), none: new Set() }, [])).toThrow();
	});

	it('rejects selecting non-data components', () => {
		const Tag = tag();
		expect(() => query().with(Tag).select(Tag)).toThrow();
	});

	it('rejects selecting components not in filter', () => {
		const Position = component({ x: f32 });
		const Velocity = component({ x: f32 });
		expect(() => query().with(Position).select(Velocity)).toThrow();
	});

	it('computes reads and writes sets', () => {
		const Position = component({ x: f32 });
		const Velocity = component({ x: f32 });
		const selector = query().with(Position, Velocity).select(Entity, read(Position), write(Velocity));

		expect(selector.reads.has(Entity)).toBe(true);
		expect(selector.writes.has(Entity)).toBe(false);
		expect(selector.reads.has(Position)).toBe(true);
		expect(selector.writes.has(Velocity)).toBe(true);
		expect(selector.reads.has(Velocity)).toBe(false);
	});
});
