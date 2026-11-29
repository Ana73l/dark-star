import { describe, expect, it } from 'vitest';

import { f32 } from '@dark-star/schema';
import { Entity, Registry, component } from '@dark-star/entities';

import { read, write } from '../../src/access';
import { entityLookup } from '../../src/entity-lookup';
import { MainCommandBuffer } from '../../src/commands/command-buffer';

describe('EntityLookup', () => {
	it('enforces read/write access', () => {
		const registry = new Registry();
		const commands = new MainCommandBuffer(registry);
		const world = { registry, queries: registry.queries, commands };

		const Position = component({ x: f32 });
		const Velocity = component({ speed: f32 });
		const Health = component({ hp: f32 });
		registry.registerComponent(Position);
		registry.registerComponent(Velocity);
		registry.registerComponent(Health);

		const entity = registry.createEntity([Position, Velocity, Health]);
		registry.setComponent(entity, Position, { x: 5 });

		const selector = entityLookup(Entity, read(Position), write(Velocity), Health);
		const resolved = selector.resolve(world);

		expect(resolved.get(entity, Entity)?.id).toBe(entity);
		// @ts-expect-error The entity ID is only available for reads.
		expect(() => resolved.get(entity, Entity, false)).toThrow();
		expect(resolved.get(entity, Position)?.x).toBe(5);
		expect(resolved.get(entity, Position, true)?.x).toBe(5);
		// @ts-expect-error Position was only declared for reads.
		expect(() => resolved.get(entity, Position, false)).toThrow();

		resolved.get(entity, Velocity)!.speed = 10;
		resolved.get(entity, Health)!.hp = 20;
		expect(registry.getComponent(entity, Velocity)?.speed).toBe(10);
		expect(registry.getComponent(entity, Health)?.hp).toBe(20);
	});

	it('reports conflicts between lookups', () => {
		const Position = component({ x: f32 });
		const readLookup = entityLookup(read(Position));
		const writeLookup = entityLookup(write(Position));

		expect(readLookup.conflictsWith(writeLookup)).toBe(true);
		expect(readLookup.conflictsWith(readLookup)).toBe(false);
	});
});
