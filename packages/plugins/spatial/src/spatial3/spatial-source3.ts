import { Entity, query, read } from '@dark-star/ecs';

import { SpatialCategory } from '../spatial-category.component';
import type { SpatialSource } from '../index-sources/spatial-source';
import { SpatialStatic } from '../spatial-static.component';

import type { Bounds3Columns } from './bounds3';
import { SpatialBounds3 } from './spatial-bounds3.component';

/**
 * Default 3D source selecting entity IDs, bounds, and optional category masks.
 *
 * @remarks All entities with {@link SpatialBounds3} are included. Entities with
 * {@link SpatialStatic} belong to the stationary source.
 */
export const DefaultSpatialSource3: SpatialSource<Bounds3Columns> = [
	query()
		.with(SpatialBounds3)
		.withAny(SpatialBounds3, SpatialCategory)
		.without(SpatialStatic)
		.select(Entity, read(SpatialBounds3), read(SpatialCategory)),
	query()
		.with(SpatialBounds3, SpatialStatic)
		.withAny(SpatialBounds3, SpatialCategory)
		.select(Entity, read(SpatialBounds3), read(SpatialCategory))
];
