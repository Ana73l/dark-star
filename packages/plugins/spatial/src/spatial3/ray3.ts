import type { Ray2 } from '../spatial2/ray2';

/**
 * A directed line segment used for 3D spatial queries.
 *
 * @remarks The direction vector must be normalized in three dimensions.
 */
export interface Ray3 extends Ray2 {
	/** Z coordinate of the origin. */
	originZ: number;
	/** Z component of the normalized direction. */
	directionZ: number;
}
