import { tag } from '@dark-star/ecs';

/**
 * Marks an entity whose 3D shape is a single point.
 *
 * @remarks
 * A point has no extent along any axis. The tag has no fields, so pair it
 * with a position component such as `Position3` to supply the coordinates.
 * A query can require the tag to distinguish navigation beacons from other
 * entities that also have a position.
 */
export const Point3 = tag().meta({
	displayName: 'Point3',
	name: '@dark-star/geometry3/Point3',
	description: 'Marks an entity as a 3D point with no physical extent.'
});
