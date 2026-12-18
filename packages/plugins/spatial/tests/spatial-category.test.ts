import { describe, expect, it } from 'vitest';

import { addCategory, hasCategory, removeCategory, spatialCategories, SpatialMask } from '../src';

describe('Spatial categories', () => {
	it('assigns independent masks in declaration order and uses them in numeric columns', () => {
		const Categories = spatialCategories('Enemy', 'Building', 'Interactable');
		const masks = new Uint32Array(2);
		masks[0] = addCategory(masks[0], Categories.Enemy);
		masks[0] = addCategory(masks[0], Categories.Interactable);
		masks[1] = addCategory(masks[1], Categories.Building);
		masks[0] = removeCategory(masks[0], Categories.Interactable);

		expect(Categories).toEqual({ Enemy: 1, Building: 2, Interactable: 4 });
		expect(hasCategory(masks[0], Categories.Enemy)).toBe(true);
		expect(hasCategory(masks[0], Categories.Interactable)).toBe(false);
		expect(hasCategory(masks[1], Categories.Enemy)).toBe(false);
		expect(addCategory(masks[0], Categories.Enemy)).toBe(Categories.Enemy);
		expect(removeCategory(masks[0], Categories.Building)).toBe(Categories.Enemy);
		expect(hasCategory(masks[1], addCategory(Categories.Enemy, Categories.Building))).toBe(true);
		expect(hasCategory(SpatialMask.None, Categories.Enemy)).toBe(false);
	});

	it('retains the unsigned value of the highest category bit', () => {
		const Categories = spatialCategories(...Array.from({ length: 32 }, (_, index) => `Category${index}`));
		const highest = Categories.Category31;
		const lowest = Categories.Category0;

		expect(highest).toBe(0x8000_0000);
		expect(addCategory(lowest, highest)).toBe(0x8000_0001);
		expect(hasCategory(SpatialMask.All, highest)).toBe(true);
		expect(removeCategory(SpatialMask.All, highest)).toBe(0x7fff_ffff);
		expect(removeCategory(highest, lowest)).toBe(highest);
		expect(removeCategory(highest, highest)).toBe(SpatialMask.None);
	});

	it('rejects duplicate names and declarations that exceed the available mask bits', () => {
		expect(() => spatialCategories('Enemy', 'Enemy')).toThrow('Spatial category names must be unique');
		expect(() => spatialCategories(...Array.from({ length: 33 }, (_, index) => `Category${index}`)))
			.toThrow('A spatial category set supports at most 32 categories');
	});

	it('supports names that overlap properties inherited from Object.prototype', () => {
		const Categories = spatialCategories('constructor', '__proto__');

		expect(Categories.constructor).toBe(1);
		expect(Categories.__proto__).toBe(2);
		expect(Object.keys(Categories)).toEqual(['constructor', '__proto__']);
		expect(Object.getPrototypeOf(Categories)).toBe(Object.prototype);
	});
});
