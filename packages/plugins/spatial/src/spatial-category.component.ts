import { component, u32 } from '@dark-star/ecs';

import type { SpatialMask, spatialCategories, addCategory, removeCategory, hasCategory } from './spatial-category';

/**
 * Stores the category bits used to filter an entity's spatial bounds.
 *
 * @remarks
 * The mask is an unsigned 32-bit value. An entity can belong to several
 * categories simultaneously. Use {@link spatialCategories} to declare their
 * names and {@link addCategory}, {@link removeCategory}, and {@link hasCategory}
 * to work with the numeric masks. The default spatial sources interpret an
 * absent component as {@link SpatialMask.All}. Supply a nonzero mask when
 * attaching the component to include the entity in category-filtered queries.
 */
export const SpatialCategory = component({ mask: u32 }).meta({
	name: '@dark-star/spatial/SpatialCategory',
	displayName: 'Spatial Category',
	description: 'Stores a bitmask of the categories used by spatial queries.'
});
