import type { EntityId, SharedParameter } from '@dark-star/ecs';

import type { SpatialMask } from './spatial-category';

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
 * The views refer to source storage and are read-only. Iterate again after
 * structural changes to obtain the current batches.
 *
 * @typeParam TBounds - Layout of the bounds columns.
 */
export type SpatialBatches<TBounds> = Iterable<readonly [
	count: number,
	entities: ArrayLike<EntityId>,
	bounds: TBounds,
	category?: SpatialCategoryColumns
]>;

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
