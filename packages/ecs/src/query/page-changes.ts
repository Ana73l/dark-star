import type { ComponentId, DataComponentDescriptor, ReadonlyTable, ReadonlyTablePage } from '@dark-star/entities';

import type { WorldContext } from '../world/world';

/**
 * @internal
 *
 * Component descriptors that store writable data in table pages.
 */
export type TrackedComponent = DataComponentDescriptor<any>;

/**
 * @internal
 *
 * The required changed, alternative changed, and required unchanged terms.
 *
 * @typeParam T - Collection of descriptors, component IDs, or physical columns.
 */
interface ChangeGroups<T> {
	/**
	 * Required terms that must all have changed.
	 */
	readonly all: T;
	/**
	 * Alternatives of which at least one must be present and changed.
	 */
	readonly some: T;
	/**
	 * Required terms that must all be unchanged.
	 */
	readonly none: T;
}

/**
 * @internal
 *
 * Component descriptors grouped by their page revision conditions.
 */
export type ChangeTerms = ChangeGroups<ReadonlySet<TrackedComponent>>;

/**
 * @internal
 *
 * Tests whether the specified table page satisfies a resolved change filter.
 *
 * @param table - Table providing the page's layout.
 * @param page - Page whose revisions are tested.
 * @returns True when the page satisfies the revision constraints.
 */
export type PagePredicate = (table: ReadonlyTable, page: ReadonlyTablePage) => boolean;

/**
 * @internal
 *
 * Resolves watched columns and compares their revisions with a consumer's checkpoint.
 */
export class PageChanges {
	/**
	 * @private
	 *
	 * Column indices cached by table ID, in the same groups as the change terms.
	 */
	readonly #columns: ChangeGroups<readonly number[]>[] = [];
	/**
	 * @private
	 *
	 * World supplying storage and consumer revision state.
	 */
	readonly #world: WorldContext;
	/**
	 * @private
	 *
	 * Resolved component IDs by change condition.
	 */
	readonly #terms: ChangeGroups<readonly ComponentId[]>;
	/**
	 * @private
	 *
	 * Registration index for a system consumer, or a negative value for a standalone result.
	 */
	#systemId = -1;
	/**
	 * @private
	 *
	 * Last completed observation for a standalone result.
	 */
	#checkpoint = 0;

	/**
	 * Resolves the watched IDs and activates the world's revision clock.
	 *
	 * @param world - Supplies storage, the revision sequence, and system checkpoints.
	 * @param terms - Change filter descriptors from the builder.
	 */
	constructor(world: WorldContext, terms: ChangeTerms) {
		const { registry, revisions } = world;
		this.#world = world;
		this.#terms = {
			all: registry.resolveComponentIds([...terms.all]),
			some: registry.resolveComponentIds([...terms.some]),
			none: registry.resolveComponentIds([...terms.none])
		};
		revisions.enable();
	}

	/**
	 * Shares an authoritative checkpoint across this system's executing threads.
	 *
	 * @param systemId - Index of the system in world registration order.
	 */
	public bind(systemId: number): void {
		this.#systemId = systemId;
	}

	/**
	 * Captures the consumer's current checkpoint for one iteration or shard plan.
	 *
	 * @returns Predicate evaluating page changes against the captured checkpoint.
	 */
	public predicate(): PagePredicate {
		const checkpoint = this.#systemId < 0 ? this.#checkpoint : this.#world.revisions.checkpoint(this.#systemId);
		return (table, page) => this.#matches(table, page, checkpoint);
	}

	/**
	 * Tests an individual page against the current consumer checkpoint.
	 *
	 * @remarks Direct page lookups may visit only part of the query. They do
	 * not acknowledge a completed standalone observation.
	 *
	 * @param table - Table supplying the watched columns.
	 * @param page - Page whose revisions are tested.
	 * @returns Whether the page satisfies the change filter.
	 */
	public matches(table: ReadonlyTable, page: ReadonlyTablePage): boolean {
		const checkpoint = this.#systemId < 0 ? this.#checkpoint : this.#world.revisions.checkpoint(this.#systemId);
		return this.#matches(table, page, checkpoint);
	}

	/**
	 * Seals the revision visible to a standalone query before it begins iteration.
	 *
	 * @returns The revision to acknowledge on completion, or zero for a system-bound query.
	 */
	public capture(): number {
		return this.#systemId < 0 ? this.#world.revisions.capture() : 0;
	}

	/**
	 * Acknowledges a fully completed standalone iteration.
	 *
	 * @param observed - Revision captured when the query started.
	 */
	public complete(observed: number): void {
		this.#checkpoint = Math.max(this.#checkpoint, observed);
	}

	/**
	 * @private
	 *
	 * Checks presence, membership changes, and watched data revisions for one page.
	 *
	 * @param table - Table providing physical columns.
	 * @param page - Page whose data and membership revisions are compared.
	 * @param checkpoint - Last acknowledged revision of this consumer.
	 * @returns True when all change constraints are met.
	 */
	#matches(table: ReadonlyTable, page: ReadonlyTablePage, checkpoint: number): boolean {
		let columns = this.#columns[table.id];
		if (!columns) {
			const { registry } = this.#world;
			const columnOf = (id: ComponentId) => registry.getComponentColumnIndex(id, table.id);
			const { all, some, none } = this.#terms;
			columns = this.#columns[table.id] = { all: all.map(columnOf), some: some.map(columnOf), none: none.map(columnOf) };
		}

		const { all, some, none } = columns;
		const rowsChanged = checkpoint === 0 || page.getChangeRevision(0) > checkpoint;

		for (const column of none) {
			if (column < 0 || rowsChanged || page.getChangeRevision(column) > checkpoint) {
				return false;
			}
		}

		for (const column of all) {
			if (column < 0 || (!rowsChanged && page.getChangeRevision(column) <= checkpoint)) {
				return false;
			}
		}

		for (const column of some) {
			if (column >= 0 && (rowsChanged || page.getChangeRevision(column) > checkpoint)) {
				return true;
			}
		}

		return some.length === 0;
	}
}
