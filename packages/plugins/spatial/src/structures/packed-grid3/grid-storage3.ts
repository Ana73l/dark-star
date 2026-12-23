import { assert } from '@dark-star/ecs';

import type { Bounds3 } from '../../spatial3/bounds3';

/** @internal Grid coordinates and storage offsets use signed 32-bit integers. */
export const INT32_MIN = -0x8000_0000;
export const INT32_MAX = 0x7fff_ffff;

/** @internal Largest handle or compact membership that fits in one unsigned word. */
export const UINT32_MAX = 0xffff_ffff;

const MIN_GRID_CAPACITY = 16;
const INITIAL_RESERVE_THRESHOLD = 65_536;
const MAX_INITIAL_RESERVE = 16_384;
const INITIAL_RESERVE_FRACTION = 1 / 32;

/**
 * @internal
 *
 * Allocates typed-array backing storage that can be shared with ECS workers.
 * Falls back to ordinary memory in environments without shared buffers.
 *
 * @param bytes - Requested byte length.
 * @returns A new, zero-initialized backing buffer.
 */
export const allocateGridBuffer = (bytes: number): ArrayBufferLike =>
	typeof SharedArrayBuffer === 'function' ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes);

/**
 * @internal
 *
 * Leaves a small reserve on large initial allocations so a few spawns do not
 * immediately double the snapshot. Subsequent growth remains geometric.
 *
 * @param required - Minimum capacity required by the next publication.
 * @param current - Capacity of the existing storage.
 * @returns Capacity that satisfies the request within the grid's index limits.
 */
export const gridCapacity = (required: number, current = 0): number => {
	assert(
		Number.isSafeInteger(required) && required >= 0 && required <= INT32_MAX,
		'Invalid grid capacity'
	);
	const reserve = current === 0 && required > INITIAL_RESERVE_THRESHOLD
		? Math.min(MAX_INITIAL_RESERVE, Math.ceil(required * INITIAL_RESERVE_FRACTION))
		: 0;

	return Math.min(INT32_MAX, Math.max(required + reserve, current * 2, MIN_GRID_CAPACITY));
};

/** @internal Cell address reserved for entries outside the packed grid. */
export const GRID_OVERFLOW = UINT32_MAX;

/**
 * @internal
 *
 * A membership stores the row above three low bits. Each set bit indicates
 * that the cell lies beyond the row's minimum cell on the corresponding axis.
 * Zero marks the first cell, including every single-cell membership.
 * Use arithmetic for row encoding so the wide fallback preserves all 31 bits.
 */
export const GRID_ROW_STRIDE = 8;

/** @internal Number of distinct rows that fit alongside three flags in a 32-bit word. */
export const GRID_COMPACT_ROWS = 2 ** 32 / GRID_ROW_STRIDE;

/**
 * @internal Decodes a layer-local row. Shift compact entries directly and
 * preserve the high row bits of wide entries with arithmetic division.
 */
export const gridRow = (entry: number): number =>
	entry <= UINT32_MAX ? entry >>> 3 : Math.floor(entry / GRID_ROW_STRIDE);

/**
 * @internal
 *
 * Allocates one word per cell membership. Layers exceeding 29 row bits use
 * doubles, which can represent every possible 34-bit membership exactly.
 */
export const gridMemberships = (capacity: number, rows: number): Uint32Array | Float64Array => {
	return rows > GRID_COMPACT_ROWS
		? new Float64Array(allocateGridBuffer(capacity * 8))
		: new Uint32Array(allocateGridBuffer(capacity * 4));
};

/** @internal Numeric columns in shared grid storage. */
export type GridFloatColumn = Float32Array | Float64Array;

/**
 * @internal
 *
 * Snapshot of axis-aligned bounds. Point layers share each axis's minimum and maximum column.
 * Packed-grid queries address these columns directly by their dense row handles.
 */
export interface GridBoundsColumns {
	minX: GridFloatColumn;
	minY: GridFloatColumn;
	minZ: GridFloatColumn;
	maxX: GridFloatColumn;
	maxY: GridFloatColumn;
	maxZ: GridFloatColumn;
}

/**
 * @internal
 *
 * Allocates three or six equally sized views over one buffer. Custom numeric sources
 * use doubles to preserve their precision, while ECS f32 bounds use floats.
 *
 * @param capacity - Number of bounds each column can store.
 * @param wide - Whether each coordinate requires double precision.
 * @param points - Whether every source row represents a point.
 * @returns Zero-initialized bound columns.
 */
export const gridBounds = (capacity: number, wide: boolean, points = false): GridBoundsColumns => {
	const Type = wide ? Float64Array : Float32Array;
	const stride = capacity * Type.BYTES_PER_ELEMENT;
	const buffer = allocateGridBuffer(stride * (points ? 3 : 6));
	const column = (offset: number): GridFloatColumn =>
		wide
			? new Float64Array(buffer, offset, capacity)
			: new Float32Array(buffer, offset, capacity);
	const minX = column(0);
	const minY = column(stride);
	const minZ = column(stride * 2);
	return {
		minX,
		minY,
		minZ,
		maxX: points ? minX : column(stride * 3),
		maxY: points ? minY : column(stride * 4),
		maxZ: points ? minZ : column(stride * 5)
	};
};

/**
 * @internal
 *
 * Copies the retained bounds into newly allocated columns during capacity growth.
 * The destination may use wider numeric storage than the source.
 *
 * @param target - Destination columns with sufficient capacity.
 * @param source - Previous columns containing the retained values.
 */
export const copyBounds = (target: GridBoundsColumns, source: GridBoundsColumns): void => {
	target.minX.set(source.minX);
	target.minY.set(source.minY);
	target.minZ.set(source.minZ);
	if (target.maxX !== target.minX) {
		target.maxX.set(source.maxX);
		target.maxY.set(source.maxY);
		target.maxZ.set(source.maxZ);
	}
};

/**
 * @internal
 *
 * Dense index-local snapshot of source rows, shared between maintenance workers
 * and queries. Handles index these columns and are valid for one publication.
 */
export interface GridRows3 {
	/** Complete ECS entity IDs in source row order. */
	readonly ids: BigUint64Array;
	/** Category masks used by query filters. */
	readonly masks: Uint32Array;
	/** Source page index for each row, used to group query results. */
	readonly pageIndices: Uint32Array;
	/** Published bounds used for exact geometric tests. */
	readonly bounds: GridBoundsColumns;
	/** Linear address of the minimum cell, or GRID_OVERFLOW. */
	readonly cellStarts: Uint32Array;
	/** Inclusive cell spans packed into three six-bit fields in XYZ order. */
	readonly cellSpans: Uint32Array;
}

/**
 * @internal
 *
 * Allocates row storage, retaining prior bounds, categories and cell memberships
 * when capacity changes. This permits unchanged pages to skip collection.
 *
 * @param capacity - Number of rows to allocate.
 * @param wide - Whether bound coordinates require double precision.
 * @param points - Whether the snapshot can share minimum and maximum columns.
 * @param previous - Optional row storage to preserve.
 * @returns Shared columns for the next publication.
 */
export const gridRows = (
	capacity: number,
	wide: boolean,
	points = true,
	previous?: GridRows3
): GridRows3 => {
	const bounds = gridBounds(capacity, wide, points);
	if (previous) {
		copyBounds(bounds, previous.bounds);
		if (previous.ids.length === capacity) {
			return { ...previous, bounds };
		}
	}
	const rows = {
		ids: new BigUint64Array(allocateGridBuffer(capacity * 8)),
		masks: new Uint32Array(allocateGridBuffer(capacity * 4)),
		pageIndices: new Uint32Array(allocateGridBuffer(capacity * 4)),
		bounds,
		cellStarts: new Uint32Array(allocateGridBuffer(capacity * 4)),
		cellSpans: new Uint32Array(allocateGridBuffer(capacity * 4))
	};
	if (previous) {
		rows.ids.set(previous.ids);
		rows.masks.set(previous.masks);
		rows.pageIndices.set(previous.pageIndices);
		rows.cellStarts.set(previous.cellStarts);
		rows.cellSpans.set(previous.cellSpans);
	}
	return rows;
};

/**
 * @internal
 *
 * Source-page identities, revisions and summaries retained across maintenance
 * passes. Each page owns a contiguous range in the dense row snapshot.
 */
export interface GridPages3 {
	/** World-local table IDs used to resolve source pages. */
	readonly tableIds: Uint32Array;
	/** Page IDs within the corresponding tables. */
	readonly pageIds: Uint32Array;
	/** First index-local handle belonging to each source page. */
	readonly starts: Uint32Array;
	/** Active row count of each source page. */
	readonly counts: Uint32Array;
	/** Last collected source membership revision. */
	readonly membership: Float64Array;
	/** Last collected bounds revision. */
	readonly boundsRevisions: Float64Array;
	/** Last collected category revision, or -1 when absent. */
	readonly categoryRevisions: Float64Array;
	/** Bit flags identifying membership, bounds and category changes in this pass. */
	readonly dirty: Uint8Array;
	/** Conservative union of the published bounds of each page. */
	readonly bounds: GridBoundsColumns;
	/** Bitwise union of the page's category masks, used to reject pages. */
	readonly anyMask: Uint32Array;
	/** Bitwise intersection of the page's category masks, used for whole-page acceptance. */
	readonly allMask: Uint32Array;
	/** One if the page contains a row that no category filter can match. */
	readonly hasZeroMask: Uint8Array;
	/** Largest non-overflow entry span on each axis of the page. */
	readonly spans: Uint8Array;
}

/**
 * @internal
 *
 * Allocates page metadata and retains the previous revisions and summaries on growth.
 *
 * @param capacity - Number of source pages to allocate.
 * @param previous - Optional previous page storage.
 * @returns Shared page columns for planning and page-oriented queries.
 */
export const gridPages = (capacity: number, previous?: GridPages3): GridPages3 => {
	const words = allocateGridBuffer(capacity * 6 * 4);
	const revisions = allocateGridBuffer(capacity * 3 * 8);
	const flags = allocateGridBuffer(capacity * 2);
	const pages = {
		tableIds: new Uint32Array(words, 0, capacity),
		pageIds: new Uint32Array(words, capacity * 4, capacity),
		starts: new Uint32Array(words, capacity * 8, capacity),
		counts: new Uint32Array(words, capacity * 12, capacity),
		anyMask: new Uint32Array(words, capacity * 16, capacity),
		allMask: new Uint32Array(words, capacity * 20, capacity),
		membership: new Float64Array(revisions, 0, capacity),
		boundsRevisions: new Float64Array(revisions, capacity * 8, capacity),
		categoryRevisions: new Float64Array(revisions, capacity * 16, capacity),
		dirty: new Uint8Array(flags, 0, capacity),
		hasZeroMask: new Uint8Array(flags, capacity, capacity),
		spans: new Uint8Array(allocateGridBuffer(capacity * 3)),
		bounds: gridBounds(capacity, true)
	};
	if (previous) {
		pages.tableIds.set(previous.tableIds);
		pages.pageIds.set(previous.pageIds);
		pages.starts.set(previous.starts);
		pages.counts.set(previous.counts);
		pages.anyMask.set(previous.anyMask);
		pages.allMask.set(previous.allMask);
		pages.hasZeroMask.set(previous.hasZeroMask);
		pages.membership.set(previous.membership);
		pages.boundsRevisions.set(previous.boundsRevisions);
		pages.categoryRevisions.set(previous.categoryRevisions);
		pages.dirty.set(previous.dirty);
		pages.spans.set(previous.spans);
		copyBounds(pages.bounds, previous.bounds);
	}
	return pages;
};

/**
 * @internal
 *
 * Immutable cell-aligned extent of a bounded uniform grid.
 *
 * @remarks
 * Every cell has a stable zero-based address, with X varying fastest, then Y,
 * then Z. The moving and stationary layers share the region and maintain their
 * own packed offsets. No cell lookup table or coordinate columns are required.
 */
export class GridRegion3 {
	/** Minimum included cell coordinates. */
	public readonly minX: number;
	public readonly minY: number;
	public readonly minZ: number;

	/** Maximum included cell coordinates. */
	public readonly maxX: number;
	public readonly maxY: number;
	public readonly maxZ: number;

	/** Number of addressable cells along each axis. */
	public readonly width: number;
	public readonly height: number;
	public readonly depth: number;

	/** Total number of addressable cells in the region. */
	public readonly count: number;

	/**
	 * Rounds the configured world bounds to inclusive cell coordinates. The cell
	 * containing the maximum world coordinate is included on every axis.
	 *
	 * @param bounds - Finite, ordered world-space bounds covered by the grid.
	 * @param cellSize - Positive finite length of a cell's side.
	 */
	constructor(bounds: Readonly<Bounds3>, cellSize: number) {
		const { minX, minY, minZ, maxX, maxY, maxZ } = bounds;
		assert(
			minX <= maxX &&
				minY <= maxY &&
				minZ <= maxZ &&
				Number.isFinite(minX) &&
				Number.isFinite(minY) &&
				Number.isFinite(minZ) &&
				Number.isFinite(maxX) &&
				Number.isFinite(maxY) &&
				Number.isFinite(maxZ),
			'Invalid spatial grid bounds'
		);

		this.minX = Math.floor(minX / cellSize);
		this.minY = Math.floor(minY / cellSize);
		this.minZ = Math.floor(minZ / cellSize);
		this.maxX = Math.floor(maxX / cellSize);
		this.maxY = Math.floor(maxY / cellSize);
		this.maxZ = Math.floor(maxZ / cellSize);
		assert(
			this.minX >= INT32_MIN &&
				this.minY >= INT32_MIN &&
				this.minZ >= INT32_MIN &&
				this.maxX <= INT32_MAX &&
				this.maxY <= INT32_MAX &&
				this.maxZ <= INT32_MAX,
			'Spatial grid bounds exceed the cell coordinate range'
		);

		this.width = this.maxX - this.minX + 1;
		this.height = this.maxY - this.minY + 1;
		this.depth = this.maxZ - this.minZ + 1;
		this.count = this.width * this.height * this.depth;
		assert(
			Number.isSafeInteger(this.count) && this.count > 0 && this.count < INT32_MAX,
			'Spatial grid region exceeds the cell capacity'
		);
	}

	/**
	 * Looks up a cell by its integer coordinates.
	 *
	 * @param x - Cell X coordinate.
	 * @param y - Cell Y coordinate.
	 * @param z - Cell Z coordinate.
	 * @returns The linear cell address, or -1 outside the region.
	 */
	public find(x: number, y: number, z: number): number {
		if (
			x < this.minX ||
			x > this.maxX ||
			y < this.minY ||
			y > this.maxY ||
			z < this.minZ ||
			z > this.maxZ
		) {
			return -1;
		}

		return x - this.minX + (y - this.minY + (z - this.minZ) * this.height) * this.width;
	}
}
