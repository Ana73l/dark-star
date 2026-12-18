/**
 * A directed line segment used for 2D spatial queries.
 *
 * @remarks
 * Supply a normalized direction vector so the ray parameter and maximum distance
 * are measured in world units. A maximum distance of zero represents the origin.
 */
export interface Ray2 {
	/** X coordinate of the origin. */
	originX: number;
	/** Y coordinate of the origin. */
	originY: number;
	/** X component of the normalized direction. */
	directionX: number;
	/** Y component of the normalized direction. */
	directionY: number;
	/** Nonnegative maximum distance along the ray. */
	maxDistance: number;
}
