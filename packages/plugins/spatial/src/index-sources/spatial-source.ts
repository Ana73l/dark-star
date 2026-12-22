import type { EntityId, SharedParameter } from '@dark-star/ecs';

import type { SpatialMask } from '../spatial-category';

/**
 * Category masks aligned with the rows of an indexed bounds batch.
 */
export interface SpatialCategoryColumns {
	/** Unsigned 32-bit mask of each entity's categories. */
	readonly mask: { readonly [index: number]: number };
}

/**
 * Reusable iteration over the active rows of a spatial source.
 *
 * @remarks
 * Each batch supplies the active row count, entity IDs, bounds columns, and
 * optional category columns. Every column uses the same row index; a missing
 * category column represents {@link SpatialMask.All} for every row in the batch.
 * Treat the columns as read-only. A source may project shapes into reusable
 * bounds columns. Iterate again after edits to obtain the current bounds.
 *
 * @typeParam TBounds - Layout of the bounds columns.
 */
export interface SpatialBatches<TBounds> extends Iterable<
	readonly [
		count: number,
		entities: ArrayLike<EntityId>,
		bounds: TBounds,
		category?: SpatialCategoryColumns
	]
> {
	/**
	 * Page identities and change revisions, available for whole-page query sources.
	 * Access on main activates world revision tracking. Access during preparation
	 * before distributing revision-based work to workers.
	 */
	readonly pages?: SpatialPages<TBounds>;
}

/**
 * Read-only views of an active storage page and its revision stamps.
 *
 * @remarks The table and page IDs identify the same storage on each ECS thread.
 * Compare the revision values and count with the last completed update to decide
 * whether a page needs collecting again. A membership change can replace rows
 * without changing their count. A missing page must be removed from the index.
 * The columns and revision getters refer to live storage, so retain the numeric
 * stamps separately when caching an index entry.
 */
export interface SpatialPage<TBounds> {
	/** ID of the page's matching table in the current world. */
	readonly tableId: number;
	/** ID of the page within its table. */
	readonly pageId: number;
	/** Active row count. The backing columns may have additional capacity. */
	readonly count: number;
	/** Full entity IDs in page row order. */
	readonly entities: ArrayLike<EntityId>;
	/** Bounds aligned with the entity IDs. Read once per page because local shapes are projected on access. */
	readonly bounds: TBounds;
	/** Optional category column aligned with the same rows. */
	readonly category?: SpatialCategoryColumns;
	/** Last change to the page's entity membership or row order. */
	readonly membershipRevision: number;
	/** Latest revision of any column contributing to the bounds, including transforms. */
	readonly boundsRevision: number;
	/** Last potential write to the category component, when present. */
	readonly categoryRevision: number | undefined;
}

/**
 * Live collection of the populated pages belonging to a spatial source.
 *
 * @remarks Page views are cached per thread. Detect additions and removals during
 * preparation, then pass the numeric IDs to
 * workers so they can obtain the same pages directly. Custom sources may
 * provide their own collection with the same revision and identity guarantees.
 */
export interface SpatialPages<TBounds> extends Iterable<SpatialPage<TBounds>> {
	/**
	 * Optional revision of the ordered page layout. It must change whenever
	 * populated pages, their identities, row counts or column layouts change.
	 * Sources supplying this revision must enumerate only populated pages.
	 * Row and component writes within a retained page use its individual revisions.
	 */
	readonly layoutRevision?: number;

	/** Returns an active matching page, or undefined if it no longer belongs to the source. */
	get(tableId: number, pageId: number): SpatialPage<TBounds> | undefined;
}

/**
 * Worker-resolvable ECS parameters that supply the two sets of indexed rows.
 *
 * @remarks Each parameter must declare conflicts with writers of its source
 * data. The two sets must be disjoint.
 * @typeParam TBounds - Layout of the bounds columns.
 */
export type SpatialSource<TBounds> = readonly [
	moving: SharedParameter<SpatialBatches<TBounds>>,
	stationary: SharedParameter<SpatialBatches<TBounds>>
];

/**
 * Thread-local source views injected into a spatial structure's constructor.
 *
 * @typeParam TBounds - Layout of the bounds columns.
 */
export interface SpatialRows<TBounds> {
	/** Rows whose bounds may change frequently. */
	readonly moving: SpatialBatches<TBounds>;
	/** Rows whose bounds are expected to change infrequently. */
	readonly stationary: SpatialBatches<TBounds>;
}
