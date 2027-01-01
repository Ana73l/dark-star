import type { Accessor } from 'solid-js';

import { Entity, NIL_ID, assert } from '@dark-star/ecs';
import type { Component, EntityId, EntityIds, QueryBuilder, QuerySelector, RelationshipTerm, World } from '@dark-star/ecs';

import { useSubscriptions } from './world-provider';

/**
 * A reusable membership filter accepted by {@link useCount} and {@link useQuery}.
 * Pass the builder directly or select only the built-in Entity column.
 *
 * @typeParam TAll - Required components in the query.
 * @typeParam TSome - Alternative components in the query.
 * @typeParam TNone - Components that exclude an entity.
 * @typeParam TRelationships - Relationship terms resolvable without external bindings.
 */
export type MembershipQuery<
	TAll extends Component,
	TSome extends Component,
	TNone extends Component,
	TRelationships extends RelationshipTerm
> = QueryBuilder<TAll, TSome, TNone, TRelationships> |
	QuerySelector<[typeof Entity], TAll, TSome, TNone, TRelationships>;

/**
 * @internal
 *
 * Resolves a membership reader once when its first consumer mounts. Change
 * filters skip unchanged pages, which would leave both lists and totals incomplete.
 *
 * @param query - Builder or entity-only selector shared by the controls.
 * @param world - World whose committed rows supply the membership.
 * @returns The live result for subsequent tick snapshots.
 */
const resolveMembership = <
	TAll extends Component,
	TSome extends Component,
	TNone extends Component,
	TRelationships extends RelationshipTerm
>(query: MembershipQuery<TAll, TSome, TNone, TRelationships>, world: World) => {
	const selector = 'select' in query ? query.select(Entity) : query;
	assert(selector.layout.length === 1 && selector.layout[0] === Entity, 'Membership queries expect only Entity IDs');
	const rows = selector.resolve(world);
	assert(!rows.pageChanges, 'Membership queries require a complete result without change filters');

	return rows;
};

/**
 * @internal
 *
 * Compares IDs in batch order. Copy the common prefix only at the first
 * difference so unchanged lists keep their identity across ticks.
 *
 * @param previous - Last published sequence of complete entity IDs.
 * @param rows - Entity-only batches from the resolved selector.
 * @returns The same list when membership and order are unchanged.
 */
const collect = (
	previous: readonly EntityId[],
	rows: Iterable<readonly [number, EntityIds]>
): readonly EntityId[] => {
	let next: EntityId[] | undefined;
	let index = 0;

	for (const [count, ids] of rows) {
		for (let row = 0; row < count; row++, index++) {
			const id = ids[row];
			if (!next && previous[index] !== id) {
				next = previous.slice(0, index);
			}

			if (next) {
				next.push(id);
			}
		}
	}

	if (next) {
		return Object.freeze(next);
	}

	return previous.length === index ? previous : Object.freeze(previous.slice(0, index));
};

/**
 * Tracks the ordered entity IDs matching a query for a list or selection menu.
 *
 * @remarks Pass a reusable builder or a selector ending in `.select(Entity)`.
 *   Readers sharing that descriptor share one scan per tick. The accessor
 *   keeps the same frozen array until an ID or its position changes. Use
 *   {@link useComponent} in a list item to subscribe to individual fields,
 *   or {@link useCount} when a control only needs the total.
 * @typeParam TAll - Required components in the query.
 * @typeParam TSome - Alternative components in the query.
 * @typeParam TNone - Components that exclude an entity.
 * @typeParam TRelationships - Relationship terms resolvable without external bindings.
 * @param query - Membership filter or entity-only selector.
 * @returns A read-only list in ECS iteration order, initially empty if the world is busy.
 * @throws If the selector reads extra columns or filters pages by change history.
 */
export const useQuery = <
	TAll extends Component,
	TSome extends Component,
	TNone extends Component,
	TRelationships extends RelationshipTerm
>(
	query: MembershipQuery<TAll, TSome, TNone, TRelationships>
): Accessor<readonly EntityId[]> => {
	const subscriptions = useSubscriptions();

	return subscriptions.watch<readonly EntityId[]>(query, NIL_ID, Object.freeze([]), () => {
		const rows = resolveMembership(query, subscriptions.world);

		if ('iterate' in rows) {
			return previous => collect(previous, rows.iterate());
		}

		return previous => collect(previous, rows);
	});
};

/**
 * Tracks the number of matching entities for a counter or an empty-state indicator.
 *
 * @remarks Ordinary filters match whole tables, so the reader sums the live
 *   row counts of their pages without visiting individual IDs. A relationship
 *   filter can select part of a page, so its reader sums the matching ranges.
 *   Both paths avoid building the ID array returned by {@link useQuery}.
 *   Controls sharing a descriptor share one count per provider. Replacing an
 *   entity with another match in the same tick leaves the total unchanged.
 * @typeParam TAll - Required components in the query.
 * @typeParam TSome - Alternative components in the query.
 * @typeParam TNone - Components that exclude an entity.
 * @typeParam TRelationships - Relationship terms resolvable without external bindings.
 * @param query - Membership filter or entity-only selector.
 * @returns A reactive total, initially zero if the world is busy.
 * @throws If the selector reads extra columns or filters pages by change history.
 */
export const useCount = <
	TAll extends Component,
	TSome extends Component,
	TNone extends Component,
	TRelationships extends RelationshipTerm
>(
	query: MembershipQuery<TAll, TSome, TNone, TRelationships>
): Accessor<number> => {
	const subscriptions = useSubscriptions();
	const key = subscriptions.derivedKey(query);

	return subscriptions.watch(key, NIL_ID, 0, () => {
		const rows = resolveMembership(query, subscriptions.world);
		if ('iterate' in rows) {
			return () => {
				let total = 0;
				for (const [count] of rows.iterate()) {
					total += count;
				}

				return total;
			};
		}

		const { tables } = rows.query;
		return () => {
			let total = 0;
			for (let i = 0, length = tables.length; i < length; i++) {
				const { pages } = tables[i];
				for (let j = 0, count = pages.length; j < count; j++) {
					total += pages[j].count;
				}
			}

			return total;
		};
	});
};
