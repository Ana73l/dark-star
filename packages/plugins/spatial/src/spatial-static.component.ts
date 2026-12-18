import { tag } from '@dark-star/ecs';

/**
 * Identifies entities whose spatial bounds change infrequently.
 *
 * @remarks
 * Default spatial sources separate tagged entities from moving entities so an
 * implementation can retain spatial data across rebuilds. A structure must
 * still account for edits, additions, removals, and changes to category masks
 * or static membership. The tag is shared by the 2D and 3D spatial sources.
 */
export const SpatialStatic = tag().meta({
	name: '@dark-star/spatial/SpatialStatic',
	displayName: 'Static Spatial Bounds',
	description: 'Identifies entities with infrequently changing spatial bounds.'
});
