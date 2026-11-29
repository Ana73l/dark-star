import { describe, expect, it } from 'vitest';

import { f32, string8 } from '@dark-star/schema';

import { event } from '../../src/event/event';
import { EventStream } from '../../src/event/event-stream';


describe('EventStream', () => {
	it('grows past its page capacity and reads by row or page', () => {
		const Damage = event({ amount: f32, label: string8(4) }, { pageCapacity: 2 });
		const stream = new EventStream(Damage);

		expect(stream.emit({ amount: 1, label: 'Hi' })).toBe(true);
		expect(stream.emit({ amount: 2, label: 'Yo' })).toBe(true);
		expect(stream.emit({ amount: 3, label: 'Go' })).toBe(true);
		expect(stream.count).toBe(3);
		expect(Array.from(stream, ([count]) => count)).toEqual([2, 1]);
		expect(stream.get(2).label).toBe('Go');

		const first = stream.get(0);
		expect(first.amount).toBe(1);
		expect(first.label).toBe('Hi');
	});

	it('retains pages on clear and starts reused slots with fresh field values', () => {
		const Hit = event({ amount: f32, label: string8(4) }, { pageCapacity: 1 });
		const stream = new EventStream(Hit);
		stream.emit({ amount: 9, label: 'hit' });
		stream.emit({ amount: 10 });
		const buffers = Array.from(stream, ([, arrays]) => arrays.amount.buffer);

		const view = stream.get(0);
		stream.getInto(0, view);
		expect(view.amount).toBe(9);

		stream.clear();
		expect(stream.count).toBe(0);
		stream.emit({ amount: 4 });
		stream.emit();
		expect(Array.from(stream, ([, arrays]) => arrays.amount.buffer)).toEqual(buffers);
		stream.getInto(0, view);
		expect(view.amount).toBe(4);
		expect(view.label).toBe('');
		expect(stream.get(1).amount).toBe(0);
	});

	it('returns false when capacity is zero', () => {
		const Empty = event({ amount: f32 }, { pageCapacity: 0 });
		const stream = new EventStream(Empty);
		expect(stream.emit({ amount: 1 })).toBe(false);
		expect(stream.count).toBe(0);
	});

	it('skips each and page iteration on empty streams', () => {
		const Damage = event({ amount: f32 }, { pageCapacity: 2 });
		const stream = new EventStream(Damage);

		let called = false;
		stream.each(() => {
			called = true;
		});
		expect(called).toBe(false);

		expect([...stream]).toEqual([]);
	});
});
