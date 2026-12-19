import { Entity, query, read } from '@dark-star/ecs';

import { SpatialCategory } from '../spatial-category.component';
import type { SpatialSource } from '../index-sources/spatial-source';
import { SpatialStatic } from '../spatial-static.component';

import type { Bounds2Columns } from './bounds2';
import { SpatialBounds2 } from './spatial-bounds2.component';

/**
 * Default 2D source selecting entity IDs, bounds, and optional category masks.
 *
 * @remarks All entities with {@link SpatialBounds2} are included. Entities with
 * {@link SpatialStatic} belong to the stationary source.
 */
export const DefaultSpatialSource2: SpatialSource<Bounds2Columns> = [
	query()
		.with(SpatialBounds2)
		.withAny(SpatialBounds2, SpatialCategory)
		.without(SpatialStatic)
		.select(Entity, read(SpatialBounds2), read(SpatialCategory)),
	query()
		.with(SpatialBounds2, SpatialStatic)
		.withAny(SpatialBounds2, SpatialCategory)
		.select(Entity, read(SpatialBounds2), read(SpatialCategory))
];
