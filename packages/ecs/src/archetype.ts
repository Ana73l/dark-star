import { Archetype as BaseArchetype } from '@dark-star/entities';
import type { Component } from '@dark-star/entities';

import { QueryBuilder } from './query';
import type { QuerySelector, SelectorItems } from './query';

/**
 * Describes a component set for spawning and querying entities.
 *
 * @remarks
 * Spawning uses the exact component set in declaration order. Querying matches every
 * table that contains those components, including tables with extra components.
 *
 * @typeParam T - Ordered tuple of component descriptors.
 */
export class Archetype<const T extends readonly Component[] = readonly Component[]> extends BaseArchetype<T> {
	/**
	 * Creates a fresh query builder requiring every component in this archetype.
	 *
	 * @remarks Additional filters can narrow the result. Tables with extra components,
	 *   including archetype extensions, still match the initial builder.
	 * @returns A builder seeded with this archetype's component descriptors.
	 */
	public query(): QueryBuilder<T[number]> {
		return new QueryBuilder<T[number]>(new Set(this.components));
	}

    /**
     * Creates an ECS archetype with additional components appended in order.
     *
     * @typeParam U - Ordered tuple of additional component descriptors.
     * @param components - Components to append after the existing components.
     * @returns A new archetype that supports {@link Archetype.select}.
     * @throws If the combined list contains a duplicate component descriptor.
     */
    public override extend<const U extends readonly Component[]>(...components: U): Archetype<readonly [...T, ...U]> {
        return Object.freeze(new Archetype(...this.components, ...components));
    }

    /**
     * Creates a query selector requiring every component in this archetype.
     *
     * @remarks
     * Use the selector to create a query system or inject it as a system parameter.
     * Selected data components must belong to the archetype. The built-in `Entity`
     * column is always available and provides read-only entity IDs.
     *
     * @typeParam TSelection - Ordered tuple of selected columns and their access modes.
     * @param accessors - Components or read/write accessors in the desired column order.
     * @returns A {@link QuerySelector} that includes tables with additional components.
     * @throws If the selection is empty or includes a tag or an undeclared data component.
     */
    public select<TSelection extends SelectorItems>(...accessors: TSelection): QuerySelector<TSelection, T[number]> {
        return this.query().select(...accessors);
    }
}

/**
 * Creates a frozen {@link Archetype} for spawning and selecting entities.
 *
 * @typeParam T - Ordered tuple of component descriptors.
 * @param components - Components in the archetype's spawn shape and query filter.
 * @returns An archetype that can be passed to spawn APIs or used to build a selector.
 * @throws If the same component descriptor appears more than once.
 *
 * @example
 * ```ts
 * import { archetype, component, f32, read, tag } from '@dark-star/ecs';
 *
 * const Position = component({ x: f32 });
 * const Damage = component({ amount: f32 });
 * const ProjectileTag = tag();
 * const Projectile = archetype(Position, ProjectileTag);
 * const Bullet = Projectile.extend(Damage);
 * const projectilePositions = Projectile.select(read(Position));
 * ```
 */
export const archetype = <const T extends readonly Component[]>(...components: T): Archetype<T> =>
    Object.freeze(new Archetype<T>(...components));
