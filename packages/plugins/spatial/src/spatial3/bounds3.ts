import type { Bounds2, Bounds2Columns, Radius2Columns } from '../spatial2/bounds2';

/**
 * Axis-aligned box in the coordinate system of a 3D spatial index.
 *
 * @remarks Each minimum coordinate must be less than or equal to its maximum.
 */
export interface Bounds3 extends Bounds2 {
	/** Minimum Z coordinate. */
	minZ: number;
	/** Maximum Z coordinate. */
	maxZ: number;
}

/**
 * One numeric column per boundary coordinate of a 3D spatial batch.
 */
export interface Bounds3Columns extends Bounds2Columns {
	/** Minimum Z coordinates. */
	readonly minZ: { readonly [index: number]: number };
	/** Maximum Z coordinates. */
	readonly maxZ: { readonly [index: number]: number };
}

/** Centers and search radii for a batch of 3D proximity queries. */
export interface Radius3Columns extends Radius2Columns {
	/** Z coordinates of the search centers. */
	readonly z: { readonly [index: number]: number };
}
