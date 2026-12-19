/**
 * Axis-aligned rectangle in the coordinate system of a 2D spatial index.
 *
 * @remarks Each minimum coordinate must be less than or equal to its maximum.
 */
export interface Bounds2 {
	/** Minimum X coordinate. */
	minX: number;
	/** Minimum Y coordinate. */
	minY: number;
	/** Maximum X coordinate. */
	maxX: number;
	/** Maximum Y coordinate. */
	maxY: number;
}

/**
 * One numeric column per boundary coordinate of a 2D spatial batch.
 *
 * @remarks
 * Each column is indexed by the same row number. The accompanying batch count
 * identifies the active prefix of each column.
 */
export interface Bounds2Columns {
	/** Minimum X coordinates. */
	readonly minX: { readonly [index: number]: number };
	/** Minimum Y coordinates. */
	readonly minY: { readonly [index: number]: number };
	/** Maximum X coordinates. */
	readonly maxX: { readonly [index: number]: number };
	/** Maximum Y coordinates. */
	readonly maxY: { readonly [index: number]: number };
}

/** Centers and search radii for a batch of 2D proximity queries. */
export interface Radius2Columns {
	/** X coordinates of the search centers. */
	readonly x: { readonly [index: number]: number };
	/** Y coordinates of the search centers. */
	readonly y: { readonly [index: number]: number };
	/** Search radius in world units for each row. */
	readonly radius: { readonly [index: number]: number };
}
