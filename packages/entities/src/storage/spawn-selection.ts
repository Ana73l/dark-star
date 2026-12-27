import { assert } from '@dark-star/misc';

import { isDataComponent, isEntityComponent } from '../component';
import type { Component, DataComponentDescriptor, Prefab } from '../component';
import type { SpawnDefinition } from '../component/prefab-layout';

/**
 * One or more writable components selected from a related prefab.
 *
 * @typeParam T - Tuple of descriptors in callback argument order.
 */
export interface RelatedSelection<T extends readonly Component[] = readonly Component[]> {
	/** Exact descriptor identifying the related entity within the root. */
	readonly prefab: Prefab;
	/** Components whose views are expanded into the initializer. */
	readonly components: T;
}

/** One writable root component or a group of related component views. */
export type SpawnSelection<T extends readonly Component[] = readonly Component[]> =
	(T[number] & DataComponentDescriptor) | RelatedSelection;

/**
 * Selects writable components from one related entity, including deeply nested parts.
 *
 * @remarks
 * The descriptor must occur exactly once beneath the root. Use distinct variants for
 * repeated parts that need different initial values. Views appear as separate callback
 * arguments at the position of this selection.
 *
 * @param prefab - Related descriptor used when declaring the root.
 * @param components - Data components on that entity, in callback order.
 * @returns A reusable selection for registry and command-buffer spawns.
 */
export const from = <T extends readonly Component[], const S extends readonly (T[number] & DataComponentDescriptor)[]>(
	prefab: Prefab<T>, ...components: S
): RelatedSelection<S> => {
	assert(components.length > 0, 'Select at least one related component');
	return Object.freeze({ prefab, components: Object.freeze(components) });
};

/**
 * @internal
 *
 * Compiles the argument order into column offsets. Retain the most recent mapping
 * per prefab and compare entries so equivalent inline selection lists also hit the cache.
 */
export class SpawnSelections {
	/** @private Last successful declaration and its prevalidated column offsets. */
	readonly #plans = new WeakMap<SpawnDefinition, { items: SpawnSelection[]; indices: number[] }>();

	/**
	 * Resolves all selections before any rows or entity IDs are reserved.
	 *
	 * @param shape - Flattened declaration containing the component columns.
	 * @param items - Root descriptors and related groups in callback order.
	 * @returns Shared indices into staged or directly bound columns.
	 */
	public resolve(shape: SpawnDefinition, items: readonly SpawnSelection[]): readonly number[] {
		const cached = this.#plans.get(shape);
		const count = items.length;
		if (cached && cached.items.length === count) {
			let i = 0;
			while (i < count && cached.items[i] === items[i]) {
				i++;
			}
			if (i === count) {
				return cached.indices;
			}
		}

		assert(count > 0, 'Select at least one component for a prefab initializer');
		const indices: number[] = [];
		const select = (owner: number, component: Component) => {
			const node = shape.nodes?.[owner];
			const index = shape.components.indexOf(component, node?.start ?? 0);
			assert(index >= 0 && (!node || index < node.end - node.targets.length),
				'Selected component does not belong to this prefab');
			assert(isDataComponent(component) && !isEntityComponent(component), 'Select writable data components only');
			assert(!indices.includes(index), 'Cannot select the same component twice');
			indices.push(index);
		};
		for (const item of items) {
			if ('prefab' in item) {
				const owners = shape.owners;
				const owner = owners?.indexOf(item.prefab) ?? -1;
				assert(owners && owner >= 0 && owner !== shape.root, 'Related prefab not found');
				assert(owners.lastIndexOf(item.prefab) === owner, 'Ambiguous related prefab selection');
				for (const component of item.components) {
					select(owner, component);
				}
			} else {
				select(shape.root ?? 0, item);
			}
		}

		this.#plans.set(shape, { items: items.slice(), indices });
		return indices;
	}
}
