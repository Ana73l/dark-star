import { describe, expect, it } from 'vitest';

import { f32 } from '@dark-star/schema';
import { Entity, Registry, singleton } from '@dark-star/entities';

import { AccessDescriptor, AccessType, isAccess, normalizeAccessor, read, write } from '../../src/access';

describe('access', () => {
	it('detects conflicts by target and write access', () => {
		const target = {};
		const otherTarget = {};
		const readA = read(target);
		const writeA = write(target);
		const readB = read(otherTarget);

		expect(readA.conflictsWith(readB)).toBe(false);
		expect(readA.conflictsWith(writeA)).toBe(true);
		expect(writeA.conflictsWith(readA)).toBe(true);
		expect(writeA.conflictsWith(readB)).toBe(false);
		expect(readA.conflictsWith({})).toBe(false);
	});

	it('resolves resolveAccess targets', () => {
		const target = {
			resolveAccess: (access: AccessType) => (access === AccessType.Read ? 'read' : 'write')
		};

		const readResult = read(target).resolve({} as any);
		const writeResult = write(target).resolve({} as any);

		expect(readResult).toBe('read');
		expect(writeResult).toBe('write');
	});

	it('resolves resolve targets', () => {
		const target = {
			resolve: () => 'resolved'
		};

		const result = read(target).resolve({} as any);
		expect(result).toBe('resolved');
	});

	it('resolves singleton component data and asserts when missing', () => {
		const registry = new Registry();
		const Health = singleton({ value: f32 });
		registry.registerComponent(Health);
		const id = registry.getComponentId(Health);
		registry.attachComponent(id, Health, { value: 42 });

		const world = { registry };
		const value = read(Health).resolve(world as any);
		expect(value.value).toBe(42);

		const Missing = singleton({ value: f32 });
		registry.registerComponent(Missing);
		const missingWorld = { registry };
		expect(() => read(Missing).resolve(missingWorld as any)).toThrow();
	});

	it('normalizes accessors and identifies AccessDescriptor instances', () => {
		const target = {};
		const access = read(target);
		const normalized = normalizeAccessor(target);

		expect(isAccess(access)).toBe(true);
		expect(isAccess(normalized)).toBe(true);
		expect(normalized).toBeInstanceOf(access.constructor);
	});

	it('treats Entity as read-only', () => {
		expect(normalizeAccessor(Entity).access).toBe(AccessType.Read);
		expect(normalizeAccessor(read(Entity)).access).toBe(AccessType.Read);
		// @ts-expect-error Entity IDs cannot be selected for writing.
		expect(() => write(Entity)).toThrow('Entity IDs are read-only');
		// @ts-expect-error Direct descriptors enforce the same rule.
		expect(() => new AccessDescriptor(AccessType.Write, Entity)).toThrow('Entity IDs are read-only');
	});

	it('handles conflict objects with target but without access', () => {
		const target = {};
		const accessor = read(target);

		expect(accessor.conflictsWith({ target })).toBe(true);
		expect(accessor.conflictsWith({ target, access: AccessType.Read })).toBe(false);
	});

});
