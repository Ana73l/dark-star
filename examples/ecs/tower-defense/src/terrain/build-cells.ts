/** Build columns advance along +X and rows along -Z. */
export const BUILD_CELL_SIZE = 12;

/** Convert a column or row to the distance of its center from the grid origin. */
export const cellCenter = (index: number): number => (index + 0.5) * BUILD_CELL_SIZE;
