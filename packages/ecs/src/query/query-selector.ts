import { assert } from '@dark-star/misc';
import { createPair, isDataComponent, isEntityComponent, wholePageRelationship, WILDCARD_ID } from '@dark-star/entities';
import type { Component, QueryFilter, RelationshipTerm } from '@dark-star/entities';

import { AccessType, normalizeAccessor } from '../access';
import type { WorldContext } from '../world/world';
import { componentAccessConflicts } from '../system/component-access';
import { QuerySystem } from '../system/system';
import type { SystemFunction, ValidSystemParameters } from '../system/system';
import type { SharedParameter, SystemParameters } from '../system/system-parameter';

import { PageChanges } from './page-changes';
import type { ChangeTerms } from './page-changes';
import { QueryResult } from './query-result';
import type { RelationshipQueryResult } from './query-result';

/**
 * @internal
 *
 * Chooses the result type for a plain query or one that binds relationship terms.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 * @typeParam TAll - Components required in every matching table.
 * @typeParam TSome - Components that are alternatives in the query filter.
 * @typeParam TNone - Components excluded by the query filter.
 * @typeParam TRelationships - Relationship terms whose bindings are carried by the query.
 */
type ResolvedQuery<
	T extends readonly unknown[],
	TAll extends Component,
	TSome extends Component,
	TNone extends Component,
	TRelationships extends RelationshipTerm
> = [TRelationships] extends [never]
	? QueryResult<T, TAll, TSome, TNone>
	: RelationshipQueryResult<T, TAll, TSome, TNone, TRelationships>;

/**
 * A query filter with ordered result columns and declared component access.
 *
 * @remarks Register it as a system parameter or use system() to make it the primary query.
 *   Relationship terms can require bindings when iterating.
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 * @typeParam TAll - Components required in every matching table.
 * @typeParam TSome - Components that are alternatives in the query filter.
 * @typeParam TNone - Components excluded by the query filter.
 * @typeParam TRelationships - Relationship terms whose bindings are carried by the query.
 */
export class QuerySelector<
    T extends readonly unknown[] = readonly unknown[],
    TAll extends Component = never,
    TSome extends Component = never,
    TNone extends Component = never,
	TRelationships extends RelationshipTerm = never
> implements SharedParameter<ResolvedQuery<T, TAll, TSome, TNone, TRelationships>> {
    /**
     * Layout describing columns and their order.
     */
    public readonly layout: readonly Component[];
    /**
     * Access modes or descriptors in selection order.
     */
    public readonly accessors: AccessType[];
    /**
     * Components or parameters that the system may read.
     */
    public readonly reads: Set<Component>;
    /**
     * Components or parameters that the system may mutate.
     */
    public readonly writes: Set<Component>;
    /**
     * Required, alternative, and excluded component constraints.
     */
    public readonly filter: QueryFilter;

    /**
     * Allows the selector to resolve against the executing thread's registry.
     */
    public readonly mainThreadOnly: false = false as const;

	/**
	 * @private
	 *
	 * Relationship terms included in the query.
	 */
	readonly #relationships: readonly TRelationships[];
	/**
	 * @private
	 *
	 * Revision filters evaluated after matching a table's component set.
	 */
	readonly #changes: ChangeTerms;
	/**
	 * @private
	 *
	 * Relationship term eligible to use the whole-page matching path.
	 */
	readonly #wholePageTerm?: RelationshipTerm;

    /**
     * Validates the selection and records the query layout and read/write sets.
     *
     * @throws If the selection is empty or includes an invalid component or access mode.
     * @param filter - Component filters used to find matching tables.
     * @param accessors - Component selections in result order.
     * @param relationships - Optional relationship terms for matching row ranges.
     * @param changes - Page revision conditions, which default to empty groups.
     */
    constructor(
		filter: QueryFilter,
		accessors: readonly unknown[],
		relationships: readonly TRelationships[] = [],
		changes: ChangeTerms = { all: new Set(), some: new Set(), none: new Set() }
	) {
        assert(accessors.length, 'select(): requires at least one data component');

        const layout: Component[] = [];
        const normalizedAccessors: AccessType[] = [];
        const reads = new Set<Component>();
        const writes = new Set<Component>();

        for (const raw of accessors) {
            const { access, target } = normalizeAccessor(raw as any);

            assert(isDataComponent(target), 'select(): only data components can be selected');
            assert(!filter.none.has(target), 'select(): component excluded via without(...)');
			assert(
				isEntityComponent(target) || filter.all.has(target) || filter.some.has(target) ||
					changes.some.has(target),
				'select(): component must be included by with(...) or withAny(...)'
			);

            layout.push(target);
            normalizedAccessors.push(access);

            if (access === AccessType.Read) {
                if (!writes.has(target)) {
                    reads.add(target);
                }
            } else {
                reads.delete(target);
                writes.add(target);
            }
        }

		for (const watched of [changes.all, changes.some, changes.none]) {
			for (const component of watched) {
				if (!writes.has(component)) {
					reads.add(component);
				}
			}
		}

        this.layout = layout;
        this.accessors = normalizedAccessors;
        this.reads = reads;
        this.writes = writes;
        this.filter = filter;
		this.#relationships = relationships;
		this.#changes = changes;
		this.#wholePageTerm = wholePageRelationship(relationships);
    }

	/**
	 * Reports whether the selector has relationship constraints.
	 *
	 * @returns True when the result binds relationship terms.
	 */
	public get hasRelationshipTerms(): boolean {
		return this.#relationships.length > 0;
	}

	/**
	 * @internal
	 *
	 * Checks whether matching work can be split by whole pages.
	 *
	 * @returns True for regular selectors and supported whole-page relationship selectors.
	 */
	public get supportsPageSharding(): boolean {
		return !this.hasRelationshipTerms || this.#wholePageTerm !== undefined;
	}

	/**
	 * Checks the selection's component access against another parameter.
	 *
	 * @param other - Other declaration or value being compared.
	 * @returns True if the declared accesses conflict.
	 */
	public conflictsWith(other: unknown): boolean {
		return componentAccessConflicts(this, other);
	}

	/**
	 * Resolves the filter and selected columns against the registry for this world.
	 *
	 * @param world - World whose registry and services resolve this operation.
	 * @returns The query result used to iterate matching rows or bind relationships.
	 */
	public resolve(world: WorldContext): ResolvedQuery<T, TAll, TSome, TNone, TRelationships> {
		const term = this.#wholePageTerm;
		const pair = term && createPair(
			world.registry.resolveComponentId(term.relation),
			typeof term.target === 'bigint' ? term.target : WILDCARD_ID
		);
		const { all, some, none } = this.#changes;
		const filter = some.size > 0 && this.filter.some.size === 0
			? { ...this.filter, some }
			: this.filter;
		const query = world.queries.registerQuery(filter, pair);
		let changes: PageChanges | undefined;
		if (all.size > 0 || some.size > 0 || none.size > 0) {
			changes = new PageChanges(world, this.#changes);
		}

		const base = new QueryResult<T, TAll, TSome, TNone>(world.registry, query, this.layout, this.accessors, undefined, changes);

		const result = this.hasRelationshipTerms ? base.withRelationships<TRelationships>(this.#relationships) : base;
		return result as ResolvedQuery<T, TAll, TSome, TNone, TRelationships>;
    }

	/**
	 * Creates a system whose only callback argument is this selector's result.
	 *
	 * @param fn - Callback receiving the resolved query result.
	 * @returns A system bound to this selector.
	 */
	public system(
		fn: SystemFunction<[QuerySelector<T, TAll, TSome, TNone, TRelationships>]>
	): QuerySystem<QuerySelector<T, TAll, TSome, TNone, TRelationships>, []>;
	/**
	 * Creates a query system with additional injected parameters.
	 *
	 * @typeParam TParams - Ordered tuple of injected parameters.
	 * @param params - Additional descriptors resolved in declaration order.
	 * @param fn - Callback receiving the query result first, followed by the resolved parameters.
	 * @returns A system bound to this selector and the additional parameters.
	 */
	public system<const TParams extends SystemParameters>(
		params: ValidSystemParameters<TParams>,
		fn: SystemFunction<[QuerySelector<T, TAll, TSome, TNone, TRelationships>, ...TParams]>
	): QuerySystem<QuerySelector<T, TAll, TSome, TNone, TRelationships>, TParams>;
	/**
	 * Constructs the query system for either supported argument form.
	 *
	 * @throws If parameter descriptors are supplied without a callback.
	 * @param fnOrParams - The callback alone or the additional parameter descriptors.
	 * @param fn - Callback for the form that supplies parameter descriptors.
	 * @returns The constructed query system.
	 */
	public system(
		fnOrParams: SystemFunction<[QuerySelector<T, TAll, TSome, TNone, TRelationships>]> | SystemParameters,
		fn?: SystemFunction<[QuerySelector<T, TAll, TSome, TNone, TRelationships>, ...SystemParameters]>
	): QuerySystem<QuerySelector<T, TAll, TSome, TNone, TRelationships>, SystemParameters> {
		if (typeof fnOrParams === 'function') {
			return new QuerySystem<QuerySelector<T, TAll, TSome, TNone, TRelationships>, []>(this, [], fnOrParams);
		}

		assert(typeof fn === 'function', 'System function parameter must be a function');

		return new QuerySystem<QuerySelector<T, TAll, TSome, TNone, TRelationships>, SystemParameters>(this, fnOrParams, fn);
	}
}
