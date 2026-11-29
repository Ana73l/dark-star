import { describe, expect, it } from 'vitest';

import { f32, string8 } from '@dark-star/schema';

import { AccessType, read, write } from '../../src/access';
import { EventRegistry } from '../../src/event/event-registry';
import { event } from '../../src/event/event';


describe('EventDescriptor', () => {
	it('resolves the same writable stream for read and write access', () => {
		const Damage = event({ amount: f32, label: string8(4) }, { pageCapacity: 2 });
		const events = new EventRegistry();
		const world = { events } as any;

		expect(Damage.pageCapacity).toBe(2);

		const writer = Damage.resolve(world);
		const readStream = read(Damage).resolve(world);

		expect(writer).toBe(events.resolve(Damage));
		expect(write(Damage).resolve(world)).toBe(writer);
		expect(readStream.emit({ amount: 1, label: 'hit' })).toBe(true);
		expect(writer.count).toBe(1);
	});

	it('detects write conflicts on matching targets', () => {
		const Damage = event({ amount: f32 });
		expect(Damage.conflictsWith(Damage)).toBe(true);
		expect(Damage.conflictsWith(read(Damage), AccessType.Read)).toBe(false);
		expect(Damage.conflictsWith(write(Damage), AccessType.Read)).toBe(true);
		expect(Damage.conflictsWith(read(Damage), AccessType.Write)).toBe(true);
		expect(Damage.conflictsWith(write(event({ amount: f32 })))).toBe(false);
	});
});
