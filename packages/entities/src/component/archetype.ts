import { assert } from '@dark-star/misc';

import type { Component } from './component';

/**
 * An ordered set of component descriptors that defines an entity shape.
 *
 * @remarks
 * Spawn initializers receive data component views in declaration order. Registries cache
 * spawn plans by descriptor, so reuse an archetype when spawning the same shape.
 *
 * @typeParam T - Ordered tuple of component descriptors.
 */
export class Archetype<const T extends readonly Component[] = readonly Component[]> {
	/**
	 * Frozen list of component descriptors in declaration order.
	 */
	public readonly components: T;

	/**
	 * Creates an archetype and freezes its component list.
	 *
	 * @param components - Components to attach to each spawned entity.
	 * @throws If the same component descriptor appears more than once.
	 */
	constructor(...components: T) {
		assert(new Set(components).size === components.length, 'An archetype cannot contain duplicate components');

		this.components = Object.freeze(components);
	}

	/**
	 * Creates an archetype by appending components in the given order.
	 *
	 * @typeParam U - Ordered tuple of additional component descriptors.
	 * @param components - Components to append after the existing components.
	 * @returns A new archetype containing the combined component list.
	 * @throws If the combined list contains a duplicate component descriptor.
	 */
	public extend<const U extends readonly Component[]>(...components: U): Archetype<readonly [...T, ...U]> {
		return Object.freeze(new Archetype(...this.components, ...components));
	}
}

/**
 * Creates a frozen {@link Archetype} with the given components.
 *
 * @typeParam T - Ordered tuple of component descriptors.
 * @param components - Components to attach to each spawned entity.
 * @returns The reusable archetype.
 * @throws If the same component descriptor appears more than once.
 *
 * @example
 * ```ts
 * import { Registry, archetype, tag } from '@dark-star/entities';
 *
 * const ProjectileTag = tag();
 * const Projectile = archetype(ProjectileTag);
 * const registry = new Registry();
 * registry.registerComponent(ProjectileTag);
 * const id = registry.createEntity(Projectile);
 * ```
 */
export const archetype = <const T extends readonly Component[]>(...components: T): Archetype<T> =>
	Object.freeze(new Archetype<T>(...components));
