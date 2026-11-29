import type { Component, ComponentId } from '../component';
import type { ReadonlyTable, TableId } from '../storage/table/table';

/**
 * Result of a query registration.
 */
export type Query = {
	/**
	 * Required, alternative, and excluded component ID sets resolved at query registration.
	 */
	readonly terms: [all: readonly ComponentId[], some: readonly ComponentId[], none: readonly ComponentId[]];
	/**
	 * Matching tables for the query.
	 */
	readonly tables: ReadonlyTable[];
	/**
	 * Set of table ids for quick membership checks.
	 */
	readonly tableIds: Set<TableId>;
	/**
	 * Monotonic counter incremented when tables are added.
	 */
	tableEpoch: number;
};

/**
 * Query filter expressed in component descriptors.
 */
export type QueryFilter = Readonly<{
	/**
	 * Components that must be present.
	 */
	all: ReadonlySet<Component>;
	/**
	 * Components where at least one must be present.
	 */
	some: ReadonlySet<Component>;
	/**
	 * Components that must be absent.
	 */
	none: ReadonlySet<Component>;
}>;
