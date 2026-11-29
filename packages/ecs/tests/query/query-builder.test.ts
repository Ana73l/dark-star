import { describe, expect, it } from 'vitest';

import { f32 } from '@dark-star/schema';
import { Entity, component, tag } from '@dark-star/entities';

import { query } from '../../src/query/query-builder';

describe('QueryBuilder', () => {
	it('builds filter sets and rejects conflicts', () => {
		const Position = component({ x: f32 });
		const Velocity = component({ x: f32 });

		const builder = query().with(Position).withAny(Velocity);
		expect(builder.filter.all.has(Position)).toBe(true);
		expect(builder.filter.some.has(Velocity)).toBe(true);

		expect(() => builder.without(Position)).toThrow();
	});

	it('rejects excluding Entity', () => {
		expect(() => query().without(Entity)).toThrow();
	});

	it('rejects withAny Entity', () => {
		expect(() => query().withAny(Entity)).toThrow();
	});

	it('dedupes repeated components', () => {
		const A = tag();
		const B = tag();
		const C = tag();
		const builder = query().with(A, A).withAny(B, B).without(C, C);

		expect(builder.filter.all.size).toBe(1);
		expect(builder.filter.some.size).toBe(1);
		expect(builder.filter.none.size).toBe(1);
	});

	it('throws when the same component is both included and excluded', () => {
		const A = tag();
		expect(() => query().with(A).without(A)).toThrow();
	});
});
