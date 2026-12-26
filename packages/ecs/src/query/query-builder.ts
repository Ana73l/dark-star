import { assert } from '@dark-star/misc';
import { isDataComponent, isEntityComponent, isRelationshipTerm, wholePageRelationship, WILDCARD_ID } from '@dark-star/entities';
import type { Component, QueryFilter, RelationshipComponent, RelationshipTerm } from '@dark-star/entities';

import { ReactiveSystem, ReactiveTrigger } from '../system/reactive-system';
import type {
	AddedArguments,
	ReactiveCallback,
	ReactiveParameters,
	RemovedArguments,
	ValidReactiveParameters
} from '../system/reactive-system';

import type { SelectorItems } from './types';
import type { TrackedComponent } from './page-changes';
import { QuerySelector } from './query-selector';

/**
 * Starts a query with no component, relationship, or page revision filters.
 *
 * @returns An empty query builder.
 */
export const query = (): QueryBuilder => new QueryBuilder();

/**
 * @internal
 *
 * A required component descriptor or a relationship constraint.
 */
type FilterTerm = Component | RelationshipTerm;

/**
 * Builds a query filter and selects the columns a system may read or write.
 *
 * @remarks Filter methods produce a new builder, so a base filter can be reused.
 * @typeParam TAll - Components required in every matching table.
 * @typeParam TSome - Components that are alternatives in the query filter.
 * @typeParam TNone - Components excluded by the query filter.
 * @typeParam TRelationships - Relationship terms whose bindings are carried by the query.
 */
export class QueryBuilder<
    TAll extends Component = never,
    TSome extends Component = never,
    TNone extends Component = never,
    TRelationships extends RelationshipTerm = never
> {
    /**
     * Starts a query requiring every supplied component or relationship term.
     *
     * @typeParam T - Tuple of required component and relationship terms.
     * @param terms - Components and relationships that must match.
     * @returns A builder with the required terms.
     */
    public static with<T extends readonly FilterTerm[]>(
        ...terms: T
    ): QueryBuilder<Extract<T[number], Component>, never, never, Extract<T[number], RelationshipTerm>> {
        return new QueryBuilder().with(...terms);
    }

    /**
     * Starts a query requiring every supplied component and a change to each on the page.
     *
     * @remarks A consumer's first run treats every matching page as changed.
     * @typeParam T - Tuple of required data component descriptors.
     * @param components - Data components whose revisions must all have changed.
     * @returns A builder with the required components and change terms.
     * @throws If a descriptor has no mutable data column.
     */
    public static withChanged<T extends readonly TrackedComponent[]>(...components: T): QueryBuilder<T[number]> {
        return new QueryBuilder().withChanged(...components);
    }

    /**
     * Starts a query that matches tables with at least one supplied component.
     *
     * @throws If the list includes the built-in Entity descriptor.
     * @typeParam T - Tuple of alternative component descriptors.
     * @param components - Alternative components for the filter.
     * @returns A builder with the alternatives.
     */
    public static withAny<T extends readonly Component[]>(...components: T): QueryBuilder<never, T[number]> {
        return new QueryBuilder().withAny(...components);
    }

    /**
     * Starts a query that yields pages when any supplied component is present and changed.
     *
     * @remarks A selected alternative is optional unless the query also requires it.
     * @typeParam T - Tuple of alternative data component descriptors.
     * @param components - Data components whose revisions can satisfy the filter.
     * @returns A builder with the alternative change terms.
     * @throws If a descriptor has no mutable data column.
     */
    public static withAnyChanged<T extends readonly TrackedComponent[]>(
        ...components: T
    ): QueryBuilder<never, T[number]> {
        return new QueryBuilder().withAnyChanged(...components);
    }

    /**
     * Starts a query that excludes any table containing a supplied component.
     *
     * @throws If the list includes the built-in Entity descriptor.
     * @typeParam T - Tuple of excluded component descriptors.
     * @param components - Components to exclude.
     * @returns A builder with the exclusions.
     */
    public static without<T extends readonly Component[]>(...components: T): QueryBuilder<never, never, T[number]> {
        return new QueryBuilder().without(...components);
    }

    /**
     * Starts a query requiring every supplied component to be present and unchanged.
     *
     * @remarks A consumer's first run establishes a baseline for later comparisons.
     * @typeParam T - Tuple of data component descriptors to watch for stability.
     * @param components - Data components whose revisions must all remain unchanged.
     * @returns A builder with the required components and stability terms.
     * @throws If a descriptor has no mutable data column.
     */
    public static withoutChanged<T extends readonly TrackedComponent[]>(...components: T): QueryBuilder<T[number]> {
        return new QueryBuilder().withoutChanged(...components);
    }

    /**
     * @private
     *
     * Components required on every matching table.
     */
    #all: ReadonlySet<Component>;
    /**
     * @private
     *
     * Components of which at least one must be present when the set is nonempty.
     */
    #some: ReadonlySet<Component>;
    /**
     * @private
     *
     * Components excluded from matching tables.
     */
    #none: ReadonlySet<Component>;
    /**
     * @private
     *
     * Relationship terms included in the query.
     */
    readonly #relationships: readonly TRelationships[];
    /**
     * @private
     *
     * Required components whose page revisions must all have changed.
     */
    readonly #allChanged: ReadonlySet<TrackedComponent>;
    /**
     * @private
     *
     * Components of which at least one must be present and changed when the set is nonempty.
     */
    readonly #someChanged: ReadonlySet<TrackedComponent>;
    /**
     * @private
     *
     * Required components whose page revisions must all be unchanged.
     */
    readonly #noneChanged: ReadonlySet<TrackedComponent>;

    /**
     * Copies the component filters and retains the relationship and page revision terms.
     *
     * @throws If a required or alternative component is also excluded.
     * @param all - Components every matching table must contain.
     * @param some - Components of which a matching table must contain at least one when nonempty.
     * @param none - Components matching tables must omit.
     * @param relationships - Additional relationship terms for row matching.
     * @param allChanged - Components that must all have changed on the page.
     * @param someChanged - Alternatives that can qualify a page when changed.
     * @param noneChanged - Components that must all be unchanged on the page.
     */
    constructor(
        all: ReadonlySet<Component> = new Set(),
        some: ReadonlySet<Component> = new Set(),
        none: ReadonlySet<Component> = new Set(),
        relationships: readonly TRelationships[] = [],
        allChanged: ReadonlySet<TrackedComponent> = new Set(),
        someChanged: ReadonlySet<TrackedComponent> = new Set(),
        noneChanged: ReadonlySet<TrackedComponent> = new Set()
    ) {
        this.#all = new Set(all);
        this.#some = new Set(some);
        this.#none = new Set(none);
        this.#relationships = relationships;
        this.#allChanged = allChanged;
        this.#someChanged = someChanged;
        this.#noneChanged = noneChanged;

        for (const component of this.#all) {
            assert(!this.#none.has(component), 'Query constraints conflict: with vs without');
        }

        for (const component of this.#some) {
            assert(!this.#none.has(component), 'Query constraints conflict: withAny vs without');
        }

        for (const component of someChanged) {
            assert(!this.#none.has(component), 'Query constraints conflict: withAnyChanged vs without');
        }
    }

    /**
     * Returns the three sets used to match archetype tables.
     *
     * @returns The required, alternative, and excluded component sets.
     */
    get filter(): QueryFilter {
        return { all: this.#all, some: this.#some, none: this.#none };
    }

    /**
     * Adds required component or relationship terms to the query.
     *
     * @throws If a component is already excluded.
     * @typeParam T - Tuple of required component and relationship terms.
     * @param terms - Components and relationships that must match.
     * @returns A new builder with the supplied requirements.
     */
    public with<T extends readonly FilterTerm[]>(
        ...terms: T
    ): QueryBuilder<
        TAll | Extract<T[number], Component>,
        TSome,
        TNone,
        TRelationships | Extract<T[number], RelationshipTerm>
    > {
        const all = new Set(this.#all);
        const relationships: (TRelationships | Extract<T[number], RelationshipTerm>)[] = this.#relationships.slice();

        for (const term of terms) {
            if (isRelationshipTerm(term)) {
                relationships.push(term as Extract<T[number], RelationshipTerm>);
            } else {
                assert(!this.#none.has(term), 'Query constraints conflict: with vs without');

                all.add(term);
            }
        }

        return new QueryBuilder(
            all, this.#some, this.#none, relationships, this.#allChanged, this.#someChanged, this.#noneChanged
        );
    }

    /**
     * Adds terms that all matches must satisfy, using the same rules as with().
     *
     * @typeParam T - Tuple of required component and relationship terms.
     * @param terms - Components or relationships to require.
     * @returns A new builder with the requirements.
     */
    public all<T extends readonly FilterTerm[]>(
        ...terms: T
    ): QueryBuilder<
        TAll | Extract<T[number], Component>,
        TSome,
        TNone,
        TRelationships | Extract<T[number], RelationshipTerm>
    > {
        return this.with(...terms);
    }

    /**
     * Requires every supplied component and yields pages where all of them have changed.
     *
     * @remarks Changes are relative to the consuming system's last successful run.
     *   Each present component qualifies on the first run. Row membership changes
     *   also qualify a page. All matching rows on a qualifying page are returned.
     *   Taking a writable view counts as a potential write. Watched data can be
     *   omitted from the selection when the callback only needs the affected IDs.
     * @typeParam T - Tuple of data component descriptors to watch.
     * @param components - Required components whose page revisions are compared.
     * @returns A new builder with the requirements and change filters.
     * @throws If a descriptor has no mutable data column or is excluded.
     *
     * @example
     * ```ts
     * const invalidatedTiles = query()
     * 	.withChanged(TileGeometry)
     * 	.select(Entity);
     * ```
     */
    public withChanged<T extends readonly TrackedComponent[]>(
        ...components: T
    ): QueryBuilder<TAll | T[number], TSome, TNone, TRelationships> {
        assertTrackableComponents(components);

        return new QueryBuilder(
            new Set([...this.#all, ...components]),
            this.#some,
            this.#none,
            this.#relationships,
            new Set([...this.#allChanged, ...components]),
            this.#someChanged,
            this.#noneChanged
        );
    }

    /**
     * Extends the set of alternative components for matching tables.
     *
     * @throws If an alternative is excluded or is the built-in Entity descriptor.
     * @typeParam T - Ordered tuple of component descriptors.
     * @param components - Components to add to the alternatives.
     * @returns A new builder with the combined alternatives.
     */
    public withAny<T extends readonly Component[]>(
        ...components: T
    ): QueryBuilder<TAll, TSome | T[number], TNone, TRelationships> {
        for (const component of components) {
            assert(!isEntityComponent(component), 'withAny(): Entity is implied for all entities');
            assert(!this.#none.has(component), 'Query constraints conflict: withAny vs without');
        }

        return new QueryBuilder(
            this.#all,
            new Set([...this.#some, ...components]),
            this.#none,
            this.#relationships,
            this.#allChanged,
            this.#someChanged,
            this.#noneChanged
        );
    }

    /**
     * Adds alternatives through withAny().
     *
     * @typeParam T - Ordered tuple of component descriptors.
     * @param components - Components to add to the alternative set.
     * @returns A new builder with the combined alternatives.
     */
    public some<T extends readonly Component[]>(
        ...components: T
    ): QueryBuilder<TAll, TSome | T[number], TNone, TRelationships> {
        return this.withAny(...components);
    }

    /**
     * Yields pages where at least one supplied component is present and has changed.
     *
     * @remarks Applies independently of withAny(). Selected alternatives are optional
     *   unless required elsewhere. To require all inputs and react to a change in any
     *   one of them, use with() followed by withAnyChanged() for the same components.
     * @typeParam T - Tuple of alternative data components to watch.
     * @param components - Components whose page revisions can satisfy the filter.
     * @returns A new builder with the combined change alternatives.
     * @throws If a descriptor has no mutable data column or is excluded.
     */
    public withAnyChanged<T extends readonly TrackedComponent[]>(
        ...components: T
    ): QueryBuilder<TAll, TSome | T[number], TNone, TRelationships> {
        assertTrackableComponents(components);

        return new QueryBuilder(
            this.#all,
            this.#some,
            this.#none,
            this.#relationships,
            this.#allChanged,
            new Set([...this.#someChanged, ...components]),
            this.#noneChanged
        );
    }

    /**
     * Adds components that matching tables must omit.
     *
     * @throws If an excluded component is required, an alternative, or the built-in Entity
     *   descriptor.
     * @typeParam T - Ordered tuple of component descriptors.
     * @param components - Components to exclude.
     * @returns A new builder with the combined exclusions.
     */
    public without<T extends readonly Component[]>(
        ...components: T
    ): QueryBuilder<TAll, TSome, TNone | T[number], TRelationships> {
        for (const component of components) {
            assert(!isEntityComponent(component), 'without(): Entity cannot be excluded');
            assert(!this.#all.has(component), 'Query constraints conflict: without vs with');
            assert(!this.#some.has(component), 'Query constraints conflict: without vs withAny');
        }

        return new QueryBuilder(
            this.#all,
            this.#some,
            new Set([...this.#none, ...components]),
            this.#relationships,
            this.#allChanged,
            this.#someChanged,
            this.#noneChanged
        );
    }

    /**
     * Adds exclusions through without().
     *
     * @typeParam T - Ordered tuple of component descriptors.
     * @param components - Components to exclude.
     * @returns A new builder with the combined exclusions.
     */
    public none<T extends readonly Component[]>(
        ...components: T
    ): QueryBuilder<TAll, TSome, TNone | T[number], TRelationships> {
        return this.without(...components);
    }

    /**
     * Requires every supplied component and yields pages where none of them changed.
     *
     * @remarks The first run establishes a checkpoint and yields no unchanged pages.
     *   Subsequent successful runs update that checkpoint even for skipped pages.
     *   Pages with new or moved rows qualify after a subsequent unchanged interval.
     * @typeParam T - Tuple of data components to watch for stability.
     * @param components - Required components whose page revisions must be unchanged.
     * @returns A new builder with the requirements and stability filters.
     * @throws If a descriptor has no mutable data column or is excluded.
     */
    public withoutChanged<T extends readonly TrackedComponent[]>(
        ...components: T
    ): QueryBuilder<TAll | T[number], TSome, TNone, TRelationships> {
        assertTrackableComponents(components);

        return new QueryBuilder(
            new Set([...this.#all, ...components]),
            this.#some,
            this.#none,
            this.#relationships,
            this.#allChanged,
            this.#someChanged,
            new Set([...this.#noneChanged, ...components])
        );
    }

	/**
	 * Runs when a matching entity gains a component, including at spawn.
	 *
	 * @remarks
	 * Filters match the resulting archetype. Data components supply a writable
	 * view valid for this invocation. Pairs also supply the target ID after any data.
	 * Updating an existing component does not count as an addition.
	 *
	 * @param component - Watched component, tag or relationship pair.
	 * @param callback - Synchronous main-thread handler for each matching entity.
	 * @returns A descriptor to pass to `registerSystem()`.
	 */
	public added<C extends Component, R>(
		component: C,
		callback: ReactiveCallback<AddedArguments<C>, R>
	): ReactiveSystem;
	/**
	 * Handles an addition with extra parameters resolved in the owning world.
	 *
	 * @param component - Watched component, tag or relationship pair.
	 * @param params - System parameters appended to the structural arguments in declaration order.
	 * @param callback - Synchronous handler. Commands it queues run in the next round of this commit.
	 * @returns A reusable reactive system descriptor.
	 */
	public added<C extends Component, const T extends ReactiveParameters, R>(
		component: C,
		params: ValidReactiveParameters<T>,
		callback: ReactiveCallback<AddedArguments<C, T>, R>
	): ReactiveSystem;
	public added(
		component: Component,
		params: ReactiveParameters | ((...args: any[]) => void),
		callback?: (...args: any[]) => void
	): ReactiveSystem {
		return this.#reactive(ReactiveTrigger.Added, component, params, callback);
	}

	/**
	 * Runs when a matching entity loses a component, including on destruction.
	 *
	 * @remarks
	 * Filters match the original archetype. Removal passes the original entity ID
	 * and, for a pair, the target ID. The removed data is no longer available.
	 * Removing a missing component has no effect.
	 *
	 * @param component - Watched component, tag or relationship pair.
	 * @param callback - Synchronous main-thread handler for each matching entity.
	 * @returns A descriptor to pass to `registerSystem()`.
	 */
	public removed<C extends Component, R>(
		component: C,
		callback: ReactiveCallback<RemovedArguments<C>, R>
	): ReactiveSystem;
	/**
	 * Handles a removal with extra parameters resolved in the owning world.
	 *
	 * @param component - Watched component, tag or relationship pair.
	 * @param params - System parameters appended to the structural arguments in declaration order.
	 * @param callback - Synchronous handler. Commands it queues run in the next round of this commit.
	 * @returns A reusable reactive system descriptor.
	 */
	public removed<C extends Component, const T extends ReactiveParameters, R>(
		component: C,
		params: ValidReactiveParameters<T>,
		callback: ReactiveCallback<RemovedArguments<C, T>, R>
	): ReactiveSystem;
	public removed(
		component: Component,
		params: ReactiveParameters | ((...args: any[]) => void),
		callback?: (...args: any[]) => void
	): ReactiveSystem {
		return this.#reactive(ReactiveTrigger.Removed, component, params, callback);
	}

    /**
     * Declares the result column order and access modes for this filter.
     *
     * @typeParam T - Ordered tuple of selected descriptors or system parameters.
     * @param accessors - Components or read/write wrappers to expose in the result. Entity IDs can
     *   be selected read-only.
     * @returns A reusable query selector.
     */
    public select<T extends SelectorItems>(...accessors: T): QuerySelector<T, TAll, TSome, TNone, TRelationships> {
        return new QuerySelector(this.filter, accessors, this.#relationships, {
            all: this.#allChanged,
            some: this.#someChanged,
            none: this.#noneChanged
        });
    }

	/**
	 * @private
	 *
	 * Converts a direct relationship condition to a table filter. Graph joins
	 * depend on other entities, while a structural transition only captures
	 * the source and destination archetypes of the entity that changed.
	 */
	#reactive(
		trigger: ReactiveTrigger,
		component: Component,
		params: ReactiveParameters | ((...args: any[]) => void),
		callback?: (...args: any[]) => void
	): ReactiveSystem {
		assert(
			!this.#allChanged.size && !this.#someChanged.size && !this.#noneChanged.size,
			'Reactive systems cannot use change-detection filters'
		);

		let filter = this.filter;
		if (this.#relationships.length) {
			const term = wholePageRelationship(this.#relationships);
			assert(term, 'Reactive systems require direct relationship filters');
			const relation = term.relation as RelationshipComponent;
			const pair = relation(typeof term.target === 'bigint' ? term.target : WILDCARD_ID);
			filter = { ...filter, all: new Set([...filter.all, pair]) };
		}

		if (typeof params === 'function') {
			return new ReactiveSystem(filter, component, trigger, [], params);
		}

		assert(callback, 'A reactive system requires a callback');
		return new ReactiveSystem(filter, component, trigger, params, callback);
	}
}

/**
 * @internal
 *
 * Validates the components supplied to a change filter at runtime.
 *
 * @param components - Descriptors supplied by the caller.
 * @throws If a descriptor has no mutable data column.
 */
const assertTrackableComponents = (components: readonly Component[]): void => {
	for (const component of components) {
		assert(isDataComponent(component) && !isEntityComponent(component), 'Change filters require data components');
	}
};
