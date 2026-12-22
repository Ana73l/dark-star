import { tag } from '@dark-star/ecs';

/**
 * Marks an entity whose 2D shape is a single point.
 *
 * @remarks
 * A point has no extent along any axis. The tag has no fields, so pair it
 * with a position component such as `Position2` to supply the coordinates.
 * A query can require the tag to distinguish waypoints from other
 * entities that also have a position.
 */
export const Point2 = tag().meta({
	displayName: 'Point2',
	name: '@dark-star/geometry2/Point2',
	description: 'Marks an entity as a 2D point with no physical extent.'
});
