import { describe, expect, it } from 'vitest';

import { uint32 } from '@dark-star/schema';

import { ComponentRegistry, NIL_ID, component, createId } from '@dark-star/entities';

describe('ComponentRegistry', () => {
	it('registers components and resolves ids', () => {
		const registry = new ComponentRegistry();
		const Position = component({ x: uint32 });
		const id = createId(1, 0);

		expect(registry.getComponentId(Position)).toBe(NIL_ID);
		registry.register(Position, id);
		expect(registry.getComponentId(Position)).toBe(id);
		expect(registry.getComponentById(id)).toBe(Position);
		expect(registry.getDataComponentById(id)).toBe(Position);

		const repeat = registry.register(Position, id);
		expect(repeat).toBe(id);
	});

	it('handles tag components and singleton tracking', () => {
		const registry = new ComponentRegistry();
		const tagComponent = component();
		const tagId = createId(2, 0);
		registry.register(tagComponent, tagId);

		expect(registry.getDataComponentById(tagId)).toBeNull();
		expect(registry.isSingleton(tagId)).toBe(false);

		registry.registerSingleton(tagId);
		expect(registry.isSingleton(tagId)).toBe(true);
	});

	it('registers pair data components and resolves ids', () => {
		const registry = new ComponentRegistry();
		const dataComponent = component({ x: uint32 });
		const otherComponent = component({ x: uint32 });
		const dataId = createId(3, 0);
		registry.register(dataComponent, dataId);

		const pairId = createId(4, 0);
		expect(registry.getDataComponentById(pairId)).toBeNull();
		registry.registerPairDataComponent(pairId, dataComponent);
		expect(registry.getDataComponentById(pairId)).toBe(dataComponent);
		registry.registerPairDataComponent(pairId, otherComponent);
		expect(registry.getDataComponentById(pairId)).toBe(dataComponent);
	});

	it('resolveComponentId(s) throw for unknown components', () => {
		const registry = new ComponentRegistry();
		const Position = component({ x: uint32 });
		expect(() => {
			registry.resolveComponentId(Position);
		}).toThrowError('Component not registered');

		expect(() => {
			registry.resolveComponentIds([Position]);
		}).toThrowError('Component not registered');
	});

	it('resolveComponentIds handles ids and mixed entries', () => {
		const registry = new ComponentRegistry();
		const Position = component({ x: uint32 });
		const Velocity = component({ x: uint32 });
		const posId = createId(6, 0);
		const velId = createId(7, 0);
		registry.register(Position, posId);
		registry.register(Velocity, velId);

		const allIds = registry.resolveComponentIds([posId, velId]);
		expect(allIds).toEqual([posId, velId]);

		const mixed = registry.resolveComponentIds([Position, velId]);
		expect(mixed).toEqual([posId, velId]);
	});

	it('dispose clears internal state', () => {
		const registry = new ComponentRegistry();
		const Position = component({ x: uint32 });
		const id = createId(5, 0);
		registry.register(Position, id);
		registry.registerSingleton(id);
		registry.dispose();
		expect(registry.getComponentId(Position)).toBe(NIL_ID);
		expect(registry.isSingleton(id)).toBe(false);
	});
});
