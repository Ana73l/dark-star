import type { RayHit, RayResultBuffer, SpatialResultBuffer } from '../../query-results';
import type { Ray3 } from '../../spatial3/ray3';
import {
	boxDistance,
	boxDistanceSquared,
	classifyBox,
	intersectsFrustum,
	rayDistance
} from '../../spatial3/bounds3-geometry';

import type { GridCellMasks3 } from './grid-cell-masks3';
import type { GridLayer3 } from './grid-layer3';
import { gridRow, INT32_MIN, UINT32_MAX } from './grid-storage3';

const FRUSTUM_GROUP_SIZE = 8;
const LINEAR_SCAN_THRESHOLD = 32;
const QUERY_TOLERANCE = 8 * Number.EPSILON;
const MAX_CELL_MAGNITUDE = -INT32_MIN;

/**
 * Classifies an inclusive run of cells along X against the planes left by its parent.
 * The outer envelope includes the longest span on each axis so a box reaching
 * into the frustum from an adjacent cell cannot be rejected. For acceptance,
 * the unexpanded run contains the minimum corner of every box it owns.
 *
 * @param planes - Six inward-facing frustum planes.
 * @param active - Mask of planes still intersecting the parent.
 * @param first - First cell along X.
 * @param last - Last cell along X.
 * @param y - Cell row.
 * @param z - Cell slice.
 * @param size - World-space cell size.
 * @param pad - Padding for rounding at cell boundaries.
 * @param spanX - Maximum number of X cells covered by a regular entry.
 * @param spanY - Maximum number of Y cells covered by a regular entry.
 * @param spanZ - Maximum number of Z cells covered by a regular entry.
 * @returns -1 for a rejected run, zero for full acceptance, or the remaining plane mask.
 */
const classifyCellRange = (
	planes: ArrayLike<number>,
	active: number,
	first: number,
	last: number,
	y: number,
	z: number,
	size: number,
	pad: number,
	spanX: number,
	spanY: number,
	spanZ: number
): number =>
	classifyBox(
		planes,
		first * size - pad,
		y * size - pad,
		z * size - pad,
		(last + spanX) * size + pad,
		(y + spanY) * size + pad,
		(z + spanZ) * size + pad,
		active,
		(last + 1) * size + pad,
		(y + 1) * size + pad,
		(z + 1) * size + pad
	);

interface SphereSearch {
	x: number;
	y: number;
	z: number;
	limit: number;
}

/**
 * @internal
 *
 * Closest handle and distance bound shared by the two layer traversals.
 * Distance is squared unless the search requires the scaled numeric fallback.
 */
export interface NearestHit3 {
	handle: number;
	distance: number;
}

/**
 * Visits the center cell first and then alternates the lower and upper sides.
 *
 * @param step - Zero-based step along an axis.
 * @returns Signed offset from the center cell.
 */
const offsetFromCenter = (step: number): number => (step % 2 === 0 ? step / 2 : -(step + 1) / 2);

/**
 * Conservative squared distance to one axis of a cell's world-space interval.
 * Padding accounts for rounding when bounds were assigned by floor division.
 *
 * @param position - Query coordinate on this axis.
 * @param cell - Integer coordinate of the cell.
 * @param size - World-space side length of a cell.
 * @param padding - Conservative floating-point error bound in world units.
 * @returns Squared lower bound for distance to the portion of a bound in the cell.
 */
const cellDistanceSquared = (
	position: number,
	cell: number,
	size: number,
	padding: number
): number => {
	const distance = Math.max(
		0,
		cell * size - padding - position,
		position - ((cell + 1) * size + padding)
	);
	return distance * distance;
};

/**
 * @internal
 *
 * Thread-local traversal over a published grid layer. Query methods append
 * matches into caller-owned buffers while maintaining reusable local scratch
 * for exact sphere filtering and ray deduplication.
 */
export class GridQueries3 {
	/** Layer providing the published shared columns for spatial traversal. */
	public readonly layer: GridLayer3;

	/**
	 * Allocated on the first grid traversal with multi-cell entries and retained across rays.
	 */
	#rayMarks?: Uint32Array;

	/**
	 * Current ray mark generation. Marks are cleared when the 32-bit sequence wraps.
	 */
	#raySequence = 0;

	/**
	 * Reusable sphere-search data supplied to the exact bounding-box tests.
	 */
	readonly #sphere: SphereSearch = { x: 0, y: 0, z: 0, limit: 0 };

	/**
	 * Creates thread-local traversal scratch for a shared grid layer.
	 *
	 * @param layer - Published grid layer whose cell and row columns are queried.
	 */
	constructor(layer: GridLayer3) {
		this.layer = layer;
	}

	/**
	 * Refines a nearest-bounds search using center-first traversal of occupied cells.
	 *
	 * @remarks Every closer match tightens the distance bound immediately. A cell
	 * can be skipped when its minimum possible distance exceeds that bound. Bounds
	 * spanning several cells are present in every intersected cell, so their
	 * closest point can be reached even when the minimum-coordinate cell is pruned.
	 * Equal-distance matches still use the lowest handle. Overflow entries are
	 * tested individually. Extreme radii use the scaled distance metric to avoid
	 * overflow or underflow.
	 *
	 * @param x - Search center X coordinate.
	 * @param y - Search center Y coordinate.
	 * @param z - Search center Z coordinate.
	 * @param radius - Inclusive maximum distance in world units.
	 * @param mask - Accepted category mask.
	 * @param base - Handle offset of this layer.
	 * @param hit - Reusable closest-hit accumulator shared between layers.
	 * @param linear - Whether the distance bound uses a scaled linear metric.
	 */
	public nearest(
		x: number,
		y: number,
		z: number,
		radius: number,
		mask: number,
		base: number,
		hit: NearestHit3,
		linear: boolean
	): void {
		const layer = this.layer;
		if (!mask || !layer.count) {
			return;
		}

		if (linear || layer.count <= LINEAR_SCAN_THRESHOLD) {
			this.#nearestRows(x, y, z, mask, base, hit, linear || radius === 0, layer.count);
			return;
		}

		const { region, extent, offsets, ends, packed, rows, cellSize: size } = layer;
		const padding = QUERY_TOLERANCE * MAX_CELL_MAGNITUDE * size;
		const reach = hit.handle < 0 ? radius : Math.min(radius, Math.sqrt(hit.distance));
		const searchPadding =
			padding + 4 * Number.EPSILON * Math.max(Math.abs(x), Math.abs(y), Math.abs(z), reach);
		const x0 = Math.max(extent[0], Math.floor((x - reach - searchPadding) / size));
		const y0 = Math.max(extent[1], Math.floor((y - reach - searchPadding) / size));
		const z0 = Math.max(extent[2], Math.floor((z - reach - searchPadding) / size));
		const x1 = Math.min(extent[3], Math.floor((x + reach + searchPadding) / size));
		const y1 = Math.min(extent[4], Math.floor((y + reach + searchPadding) / size));
		const z1 = Math.min(extent[5], Math.floor((z + reach + searchPadding) / size));
		const volume =
			Math.max(0, x1 - x0 + 1) * Math.max(0, y1 - y0 + 1) * Math.max(0, z1 - z0 + 1);
		if (volume > layer.count) {
			this.#nearestRows(x, y, z, mask, base, hit, linear || radius === 0, layer.count);
			return;
		}

		// Overflow bounds may extend across the search center even when all regular
		// cells are distant. Incorporate them before traversing the packed region.
		this.#nearestRows(
			x,
			y,
			z,
			mask,
			base,
			hit,
			radius === 0,
			layer.overflowCount,
			layer.overflow
		);
		if (!volume || offsets.length === 1) {
			return;
		}

		const unfiltered = layer.matchesAll(mask);
		const cellMasks = unfiltered ? undefined : layer.cellMasks(mask);
		const centerX = Math.max(x0, Math.min(x1, Math.floor(x / size)));
		const centerY = Math.max(y0, Math.min(y1, Math.floor(y / size)));
		const centerZ = Math.max(z0, Math.min(z1, Math.floor(z / size)));
		const reachX = 2 * Math.max(centerX - x0, x1 - centerX);
		const reachY = 2 * Math.max(centerY - y0, y1 - centerY);
		const reachZ = 2 * Math.max(centerZ - z0, z1 - centerZ);
		const { minX, minY, minZ, width, height } = region;
		const { masks, bounds } = rows;
		const { minX: ax, minY: ay, minZ: az, maxX: bx, maxY: by, maxZ: bz } = bounds;
		let distance = hit.distance;
		let best = hit.handle;

		// Two consecutive rejected steps exhaust both sides of an axis. Further
		// cells on either side cannot have a smaller lower bound.
		let rejectedZ = 0;
		for (let stepZ = 0; stepZ <= reachZ; stepZ++) {
			const cellZ = centerZ + offsetFromCenter(stepZ);
			const dz =
				cellZ < z0 || cellZ > z1 ? Infinity : cellDistanceSquared(z, cellZ, size, padding);
			if (dz > distance) {
				if (++rejectedZ === 2) {
					break;
				}
				continue;
			}
			rejectedZ = 0;

			let rejectedY = 0;
			for (let stepY = 0; stepY <= reachY; stepY++) {
				const cellY = centerY + offsetFromCenter(stepY);
				const dy =
					cellY < y0 || cellY > y1
						? Infinity
						: cellDistanceSquared(y, cellY, size, padding);
				const partial = dy + dz;
				if (partial > distance) {
					if (++rejectedY === 2) {
						break;
					}
					continue;
				}
				rejectedY = 0;
				const baseCell = (cellY - minY + (cellZ - minZ) * height) * width - minX;

				let rejectedX = 0;
				for (let stepX = 0; stepX <= reachX; stepX++) {
					const cellX = centerX + offsetFromCenter(stepX);
					const dx =
						cellX < x0 || cellX > x1
							? Infinity
							: cellDistanceSquared(x, cellX, size, padding);
					if (dx + dy + dz > distance) {
						if (++rejectedX === 2) {
							break;
						}
						continue;
					}
					rejectedX = 0;
					const cell = baseCell + cellX;
					if (cellMasks && !cellMasks.matches(cell, mask)) {
						continue;
					}
					const end = ends[cell];
					// Keep both distance loops inline. Choosing once per cell preserves
					// early mask rejection without loading masks for unfiltered queries.
					if (unfiltered) {
						for (let i = offsets[cell]; i < end; i++) {
							const row = gridRow(packed[i]);
							const xDistance = Math.max(0, ax[row] - x, x - bx[row]);
							let candidate = xDistance * xDistance;
							if (candidate > distance) {
								continue;
							}
							const yDistance = Math.max(0, ay[row] - y, y - by[row]);
							candidate += yDistance * yDistance;
							if (candidate > distance) {
								continue;
							}
							const zDistance = Math.max(0, az[row] - z, z - bz[row]);
							candidate += zDistance * zDistance;
							if (
								radius === 0 &&
								(xDistance !== 0 || yDistance !== 0 || zDistance !== 0)
							) {
								continue;
							}
							const handle = base + row;
							if (
								candidate < distance ||
								(candidate === distance && (best < 0 || handle < best))
							) {
								distance = candidate;
								best = handle;
							}
						}
						continue;
					}
					for (let i = offsets[cell]; i < end; i++) {
						const row = gridRow(packed[i]);
						if (!(masks[row] & mask)) {
							continue;
						}
						const xDistance = Math.max(0, ax[row] - x, x - bx[row]);
						let candidate = xDistance * xDistance;
						if (candidate > distance) {
							continue;
						}
						const yDistance = Math.max(0, ay[row] - y, y - by[row]);
						candidate += yDistance * yDistance;
						if (candidate > distance) {
							continue;
						}
						const zDistance = Math.max(0, az[row] - z, z - bz[row]);
						candidate += zDistance * zDistance;
						if (
							radius === 0 &&
							(xDistance !== 0 || yDistance !== 0 || zDistance !== 0)
						) {
							continue;
						}
						const handle = base + row;
						if (
							candidate < distance ||
							(candidate === distance && (best < 0 || handle < best))
						) {
							distance = candidate;
							best = handle;
						}
					}
				}
			}
		}
		hit.distance = distance;
		hit.handle = best;
	}

	/**
	 * Appends unique sphere intersections from this layer. Uses an AABB search to find candidates
	 * and exact box distance to reject false positives. Large or tiny radii use a scaled distance
	 * test to avoid overflow or underflow.
	 *
	 * @param x - Search center X coordinate.
	 * @param y - Search center Y coordinate.
	 * @param z - Search center Z coordinate.
	 * @param radius - Maximum distance from the center.
	 * @param mask - Accepted category mask.
	 * @param base - Handle offset of this layer.
	 * @param out - Result buffer receiving matching handles.
	 */
	public radius(
		x: number,
		y: number,
		z: number,
		radius: number,
		mask: number,
		base: number,
		out: SpatialResultBuffer
	): void {
		const sphere = this.#sphere;
		sphere.x = x;
		sphere.y = y;
		sphere.z = z;
		sphere.limit = radius * radius;
		const linear = !Number.isFinite(sphere.limit) || (sphere.limit === 0 && radius > 0);
		const start = out.count;
		this.aabb(
			x - radius,
			y - radius,
			z - radius,
			x + radius,
			y + radius,
			z + radius,
			mask,
			base,
			out,
			0,
			linear ? undefined : sphere
		);
		if (linear) {
			const bounds = this.layer.rows.bounds;
			const handles = out.handles;
			let write = start;
			for (let i = start; i < out.count; i++) {
				if (boxDistance(bounds, handles[i] - base, x, y, z) <= radius) {
					handles[write++] = handles[i];
				}
			}
			out.count = write;
		}
	}

	/**
	 * Culls whole X rows before descending into groups of adjacent cells.
	 * Only planes that cut a parent range need testing at the next level.
	 * Visiting cells in their original order preserves flat handle order.
	 * Each box is emitted only from its minimum corner cell, while overflow
	 * entries receive individual tests.
	 *
	 * @param planes - Six inward-facing plane equations.
	 * @param mask - Accepted category mask.
	 * @param base - Handle offset of this layer for flat results.
	 * @param out - Flat result buffer or a cleared visibility bitmap with one bit per
	 *   layer-local row. Page queries consume the bitmap in source order.
	 * @param partition - Optional build partition owning a slice of each cell and the
	 *   corresponding overflow range. Its bitmap starts one extra word later per
	 *   partition so two adjacent ranges never share a writable word.
	 */
	public frustum(
		planes: ArrayLike<number>,
		mask: number,
		base: number,
		out: SpatialResultBuffer | Uint32Array,
		partition = -1
	): void {
		const layer = this.layer;
		const { region, extent, rows, packed, span, ranges, cellSize: size } = layer;
		const sliced = partition >= 0;
		const offsets = sliced ? layer.ownerStarts(ranges.rowStarts[partition]) : layer.offsets;
		const ends = sliced ? layer.ownerEnds(ranges.rowEnds[partition]) : layer.ends;
		const shift = sliced ? partition : 0;
		const grouped = out instanceof Uint32Array;
		if (sliced && grouped) {
			const first = ranges.rowStarts[partition] >>> 5;
			const end = Math.ceil(ranges.rowEnds[partition] / 32);
			out.fill(0, first + shift, end + shift);
		}
		const { minX, minY, minZ, width, height } = region;
		const { masks, bounds } = rows;
		const pad = QUERY_TOLERANCE * size * MAX_CELL_MAGNITUDE;
		const spanX = span[0] + 1,
			spanY = span[1] + 1,
			spanZ = span[2] + 1;
		const unfiltered = layer.matchesAll(mask);
		const cellMasks = unfiltered ? undefined : layer.cellMasks(mask);
		let handles = grouped ? out : out.handles;
		let write = grouped ? 0 : out.count;
		for (let z = extent[2]; z <= extent[5]; z++) {
			for (let y = extent[1]; y <= extent[4]; y++) {
				const baseCell = (y - minY + (z - minZ) * height) * width - minX;
				const rowPlanes = classifyCellRange(
					planes, 63, extent[0], extent[3], y, z, size, pad, spanX, spanY, spanZ
				);
				if (rowPlanes < 0) {
					continue;
				}

				for (let first = extent[0]; first <= extent[3]; first += FRUSTUM_GROUP_SIZE) {
					const last = Math.min(first + FRUSTUM_GROUP_SIZE - 1, extent[3]);
					let groupPlanes = rowPlanes;
					if (rowPlanes && (first !== extent[0] || last !== extent[3])) {
						groupPlanes = classifyCellRange(
							planes, rowPlanes, first, last, y, z, size, pad, spanX, spanY, spanZ
						);
						if (groupPlanes < 0) {
							continue;
						}
					}

					for (let x = first; x <= last; x++) {
						const cell = baseCell + x;
						if (offsets[cell] === ends[cell]) {
							continue;
						}
						const active = groupPlanes && first !== last
							? classifyCellRange(planes, groupPlanes, x, x, y, z, size, pad, spanX, spanY, spanZ)
							: groupPlanes;
						if (active < 0 || (cellMasks && !cellMasks.matches(cell, mask))) {
							continue;
						}
						const end = ends[cell];
						for (let i = offsets[cell]; i < end; i++) {
							const entry = packed[i];
							const row = gridRow(entry);
							if (
								(entry & 7) === 0 &&
								(unfiltered || masks[row] & mask) &&
								(active === 0 || intersectsFrustum(planes, bounds, row, active))
							) {
								if (grouped) {
									out[(row >>> 5) + shift] |= 1 << (row & 31);
									continue;
								}
								if (write === handles.length) {
									out.count = write;
									out.reserve(write + 1);
									handles = out.handles;
								}
								handles[write++] = base + row;
							}
						}
					}
				}
			}
		}
		if (!grouped) {
			out.count = write;
		}

		const first = sliced ? ranges.overflowOffsets[partition] : 0;
		const count = sliced ? ranges.overflowCounts[partition] : layer.overflowCount;
		for (let i = first; i < first + count; i++) {
			const row = layer.overflow[i];
			if ((unfiltered || masks[row] & mask) && intersectsFrustum(planes, bounds, row, 63)) {
				if (grouped) {
					out[(row >>> 5) + shift] |= 1 << (row & 31);
				} else {
					out.reserve(out.count + 1);
					out.handles[out.count++] = base + row;
				}
			}
		}
	}

	/**
	 * Appends exact box intersections using the cells intersecting the query. The canonical first
	 * common cell owns the match, so entries spanning multiple cells appear once without a set or
	 * per-query marks. Small, full-region or very broad searches may scan the row snapshot
	 * directly.
	 *
	 * @param minX - Minimum query X coordinate.
	 * @param minY - Minimum query Y coordinate.
	 * @param minZ - Minimum query Z coordinate.
	 * @param maxX - Maximum query X coordinate.
	 * @param maxY - Maximum query Y coordinate.
	 * @param maxZ - Maximum query Z coordinate.
	 * @param mask - Accepted category mask.
	 * @param base - Handle offset of this layer.
	 * @param out - Result buffer receiving matches.
	 * @param first - Minimum layer-local row permitted by the search, used to enumerate unique
	 *   pairs.
	 * @param sphere - Optional sphere for exact distance filtering after the box test.
	 */
	public aabb(
		minX: number,
		minY: number,
		minZ: number,
		maxX: number,
		maxY: number,
		maxZ: number,
		mask: number,
		base: number,
		out: SpatialResultBuffer,
		first = 0,
		sphere?: SphereSearch
	): void {
		const layer = this.layer;
		if (!mask || first >= layer.count) {
			return;
		}
		const extent = layer.extent;
		const size = layer.cellSize;
		const x0 = Math.max(extent[0], Math.floor(minX / size));
		const y0 = Math.max(extent[1], Math.floor(minY / size));
		const z0 = Math.max(extent[2], Math.floor(minZ / size));
		const x1 = Math.min(extent[3], Math.floor(maxX / size));
		const y1 = Math.min(extent[4], Math.floor(maxY / size));
		const z1 = Math.min(extent[5], Math.floor(maxZ / size));
		const hasCells = extent[0] <= extent[3] && layer.offsets.length > 1;
		const cellVolume =
			Math.max(0, x1 - x0 + 1) * Math.max(0, y1 - y0 + 1) * Math.max(0, z1 - z0 + 1);
		if (
			layer.count <= LINEAR_SCAN_THRESHOLD ||
			cellVolume > layer.count ||
			(hasCells &&
				x0 === extent[0] &&
				y0 === extent[1] &&
				z0 === extent[2] &&
				x1 === extent[3] &&
				y1 === extent[4] &&
				z1 === extent[5])
		) {
			this.#scan(minX, minY, minZ, maxX, maxY, maxZ, mask, base, out, first, sphere);
			return;
		}
		if (hasCells && x0 <= x1 && y0 <= y1 && z0 <= z1) {
			const unfiltered = layer.matchesAll(mask);
			const cellMasks = unfiltered ? undefined : layer.cellMasks(mask);
			const { minX: cellX, minY: cellY, minZ: cellZ, width, height } = layer.region;
			for (let z = z0; z <= z1; z++) {
				for (let y = y0; y <= y1; y++) {
					const baseCell = (y - cellY + (z - cellZ) * height) * width - cellX;
					for (let x = x0; x <= x1; x++) {
						const cell = baseCell + x;
						if (cellMasks && !cellMasks.matches(cell, mask)) {
							continue;
						}
						this.#cell(
							cell,
							x,
							y,
							z,
							x0,
							y0,
							z0,
							minX,
							minY,
							minZ,
							maxX,
							maxY,
							maxZ,
							mask,
							unfiltered,
							base,
							out,
							first,
							sphere
						);
					}
				}
			}
		}
		const { overflow, overflowCount, rows } = layer;
		const bounds = rows.bounds;
		for (let i = 0; i < overflowCount; i++) {
			const row = overflow[i];
			if (
				row >= first &&
				rows.masks[row] & mask &&
				bounds.minX[row] <= maxX &&
				bounds.maxX[row] >= minX &&
				bounds.minY[row] <= maxY &&
				bounds.maxY[row] >= minY &&
				bounds.minZ[row] <= maxZ &&
				bounds.maxZ[row] >= minZ &&
				(!sphere ||
					boxDistanceSquared(bounds, row, sphere.x, sphere.y, sphere.z) <= sphere.limit)
			) {
				out.reserve(out.count + 1);
				out.handles[out.count++] = base + row;
			}
		}
	}

	/**
	 * Traverses grid cells in ray order using incremental boundary distances. Exact slab
	 * intersections determine the result, and row marks prevent repeated tests for multi-cell
	 * entries. Overflow entries are tested separately.
	 *
	 * @param ray - Ray origin, direction and maximum ray parameter.
	 * @param mask - Accepted category mask.
	 * @param base - Handle offset of this layer.
	 * @param out - Optional buffer receiving all ray intersections.
	 * @param hit - Optional closest-hit accumulator used to shorten the traversal.
	 */
	public ray(ray: Ray3, mask: number, base: number, out?: RayResultBuffer, hit?: RayHit): void {
		const layer = this.layer;
		if (!mask || !layer.count) {
			return;
		}
		const { extent, cellSize: size } = layer;
		const {
			originX: ox,
			originY: oy,
			originZ: oz,
			directionX: dx,
			directionY: dy,
			directionZ: dz
		} = ray;
		const minX = extent[0] * size,
			minY = extent[1] * size,
			minZ = extent[2] * size;
		const maxX = (extent[3] + 1) * size,
			maxY = (extent[4] + 1) * size,
			maxZ = (extent[5] + 1) * size;
		const limit = Math.min(ray.maxDistance, hit?.distance ?? Infinity);
		let entry = Infinity;
		let exit = -Infinity;
		if (extent[0] <= extent[3] && layer.offsets.length > 1) {
			entry = rayDistance(ray, minX, minY, minZ, maxX, maxY, maxZ, limit);
			exit = Math.min(
				limit,
				dx === 0 ? Infinity : ((dx > 0 ? maxX : minX) - ox) / dx,
				dy === 0 ? Infinity : ((dy > 0 ? maxY : minY) - oy) / dy,
				dz === 0 ? Infinity : ((dz > 0 ? maxZ : minZ) - oz) / dz
			);
		}
		const { masks } = layer.rows;
		if (
			layer.count <= LINEAR_SCAN_THRESHOLD ||
			(entry < Infinity &&
				(!Number.isFinite(exit) ||
					((exit - entry) * (Math.abs(dx) + Math.abs(dy) + Math.abs(dz))) / size >
						layer.count * 2))
		) {
			for (let row = 0; row < layer.count; row++) {
				if (masks[row] & mask) {
					this.#rayEntry(row, ray, base, out, hit);
				}
			}
			return;
		}
		for (let i = 0; i < layer.overflowCount; i++) {
			const row = layer.overflow[i];
			if (masks[row] & mask) {
				this.#rayEntry(row, ray, base, out, hit);
			}
		}
		if (!Number.isFinite(entry) || entry > Math.min(exit, hit?.distance ?? Infinity)) {
			return;
		}
		// The traversal visits each cell once. Only rows packed into multiple
		// cells can repeat, and overflow rows were already tested separately.
		const span = layer.span;
		const marks = span[0] || span[1] || span[2] ? this.#beginRayMarks(layer.count) : undefined;
		const cellMasks = layer.cellMasks(mask);
		const { region } = layer;
		let x = Math.max(extent[0], Math.min(extent[3], Math.floor((ox + dx * entry) / size)));
		let y = Math.max(extent[1], Math.min(extent[4], Math.floor((oy + dy * entry) / size)));
		let z = Math.max(extent[2], Math.min(extent[5], Math.floor((oz + dz * entry) / size)));
		const sx = Math.sign(dx),
			sy = Math.sign(dy),
			sz = Math.sign(dz);
		const stepX = dx === 0 ? Infinity : size / Math.abs(dx);
		const stepY = dy === 0 ? Infinity : size / Math.abs(dy);
		const stepZ = dz === 0 ? Infinity : size / Math.abs(dz);
		let nextX = dx === 0 ? Infinity : ((x + (sx > 0 ? 1 : 0)) * size - ox) / dx;
		let nextY = dy === 0 ? Infinity : ((y + (sy > 0 ? 1 : 0)) * size - oy) / dy;
		let nextZ = dz === 0 ? Infinity : ((z + (sz > 0 ? 1 : 0)) * size - oz) / dz;
		// Cell coordinates change on every iteration, even for simultaneous crossings.
		while (
			x >= extent[0] &&
			x <= extent[3] &&
			y >= extent[1] &&
			y <= extent[4] &&
			z >= extent[2] &&
			z <= extent[5]
		) {
			// The occupied extent is inside the grid. Only incident cells need a bounds check.
			const cell =
				x -
				region.minX +
				(y - region.minY + (z - region.minZ) * region.height) * region.width;
			this.#rayCell(cell, ray, mask, base, marks, cellMasks, out, hit);
			const next = Math.min(nextX, nextY, nextZ);
			const stop = Math.min(exit, hit?.distance ?? Infinity);
			const tolerance = QUERY_TOLERANCE * Math.max(1, Math.abs(next), Math.abs(stop));
			if (!Number.isFinite(next) || next > stop + tolerance) {
				break;
			}
			const crossX = nextX <= next + tolerance;
			const crossY = nextY <= next + tolerance;
			const crossZ = nextZ <= next + tolerance;
			// Include all incident cells at edges/corners. Bounds touching cell
			// boundaries are indexed inclusively, so grazing hits must be retained.
			if ((crossX && crossY) || (crossX && crossZ) || (crossY && crossZ)) {
				const axes = (crossX ? 1 : 0) | (crossY ? 2 : 0) | (crossZ ? 4 : 0);
				for (let side = 1; side < axes; side++) {
					if ((side & axes) === side) {
						this.#rayCell(
							region.find(
								x + (side & 1 ? sx : 0),
								y + (side & 2 ? sy : 0),
								z + (side & 4 ? sz : 0)
							),
							ray,
							mask,
							base,
							marks,
							cellMasks,
							out,
							hit
						);
					}
				}
			}
			if (crossX) {
				x += sx;
				nextX += stepX;
			}
			if (crossY) {
				y += sy;
				nextY += stepY;
			}
			if (crossZ) {
				z += sz;
				nextZ += stepZ;
			}
		}
	}

	/**
	 * Releases the thread-local ray mark storage.
	 */
	public dispose(): void {
		this.#rayMarks = undefined;
		this.#raySequence = 0;
	}

	/**
	 * Refines the nearest hit by scanning all rows or a list of overflow handles.
	 * Used when the search is small, broad, or requires scaled distance arithmetic.
	 *
	 * @param x - Search center X coordinate.
	 * @param y - Search center Y coordinate.
	 * @param z - Search center Z coordinate.
	 * @param mask - Accepted category mask.
	 * @param base - Handle offset of this layer.
	 * @param hit - Closest-hit accumulator.
	 * @param linear - Whether to use the scaled distance metric.
	 * @param count - Number of active rows or handles to test.
	 * @param handles - Optional list of layer-local row indices.
	 */
	#nearestRows(
		x: number,
		y: number,
		z: number,
		mask: number,
		base: number,
		hit: NearestHit3,
		linear: boolean,
		count: number,
		handles?: Uint32Array
	): void {
		const { bounds, masks } = this.layer.rows;
		const metric = linear ? boxDistance : boxDistanceSquared;
		let distance = hit.distance;
		let best = hit.handle;
		for (let i = 0; i < count; i++) {
			const row = handles ? handles[i] : i;
			if (!(masks[row] & mask)) {
				continue;
			}
			const candidate = metric(bounds, row, x, y, z);
			const handle = base + row;
			if (candidate < distance || (candidate === distance && (best < 0 || handle < best))) {
				distance = candidate;
				best = handle;
			}
		}
		hit.distance = distance;
		hit.handle = best;
	}

	/**
	 * Scans published bounds directly for small or full-region searches. Applies the same category,
	 * row range and optional spherical predicates as cell traversal.
	 */
	#scan(
		minX: number,
		minY: number,
		minZ: number,
		maxX: number,
		maxY: number,
		maxZ: number,
		mask: number,
		base: number,
		out: SpatialResultBuffer,
		first: number,
		sphere?: SphereSearch
	): void {
		const { rows, count } = this.layer;
		const { masks, bounds } = rows;
		const { minX: ax, minY: ay, minZ: az, maxX: bx, maxY: by, maxZ: bz } = bounds;
		let handles = out.handles;
		let write = out.count;
		for (let row = first; row < count; row++) {
			if (
				masks[row] & mask &&
				ax[row] <= maxX &&
				bx[row] >= minX &&
				ay[row] <= maxY &&
				by[row] >= minY &&
				az[row] <= maxZ &&
				bz[row] >= minZ &&
				(!sphere ||
					boxDistanceSquared(bounds, row, sphere.x, sphere.y, sphere.z) <= sphere.limit)
			) {
				if (write === handles.length) {
					out.count = write;
					out.reserve(write + 1);
					handles = out.handles;
				}
				handles[write++] = base + row;
			}
		}
		out.count = write;
	}

	/**
	 * Tests members of a single query cell. The ownership mask checks whether this is the first
	 * shared cell on every axis, preventing duplicate matches for overlapping multi-cell entries.
	 */
	#cell(
		cell: number,
		x: number,
		y: number,
		z: number,
		x0: number,
		y0: number,
		z0: number,
		minX: number,
		minY: number,
		minZ: number,
		maxX: number,
		maxY: number,
		maxZ: number,
		mask: number,
		unfiltered: boolean,
		base: number,
		out: SpatialResultBuffer,
		first: number,
		sphere?: SphereSearch
	): void {
		const { rows, packed, offsets, ends } = this.layer;
		const { masks, bounds } = rows;
		const { minX: ax, minY: ay, minZ: az, maxX: bx, maxY: by, maxZ: bz } = bounds;
		const end = ends[cell];
		const required = (x !== x0 ? 1 : 0) | (y !== y0 ? 2 : 0) | (z !== z0 ? 4 : 0);
		let handles = out.handles;
		let write = out.count;
		for (let index = offsets[cell]; index < end; index++) {
			const entry = packed[index];
			const row = gridRow(entry);
			if (
				(entry & required) === 0 &&
				row >= first &&
				(unfiltered || masks[row] & mask) &&
				ax[row] <= maxX &&
				bx[row] >= minX &&
				ay[row] <= maxY &&
				by[row] >= minY &&
				az[row] <= maxZ &&
				bz[row] >= minZ &&
				(!sphere ||
					boxDistanceSquared(bounds, row, sphere.x, sphere.y, sphere.z) <= sphere.limit)
			) {
				if (write === handles.length) {
					out.count = write;
					out.reserve(write + 1);
					handles = out.handles;
				}
				handles[write++] = base + row;
			}
		}
		out.count = write;
	}

	/**
	 * Starts a new mark generation for a ray through a layer with multi-cell entries.
	 * A zero mark always means unvisited, including after the generation wraps.
	 *
	 * @param count - Number of rows in the published layer.
	 * @returns Thread-local marks indexed by layer-local row.
	 */
	#beginRayMarks(count: number): Uint32Array {
		const capacity = this.#rayMarks?.length ?? 0;
		if (!this.#rayMarks || count > capacity) {
			this.#rayMarks = new Uint32Array(Math.max(count, capacity * 2));
		}
		if (++this.#raySequence > UINT32_MAX) {
			this.#rayMarks.fill(0);
			this.#raySequence = 1;
		}
		return this.#rayMarks;
	}

	/**
	 * Tests the packed rows of an incident cell against the ray. Single-cell layers
	 * visit rows directly, while multi-cell layers mark each row on first use.
	 */
	#rayCell(
		cell: number,
		ray: Ray3,
		mask: number,
		base: number,
		marks: Uint32Array | undefined,
		cellMasks: GridCellMasks3 | undefined,
		out?: RayResultBuffer,
		hit?: RayHit
	): void {
		const { offsets, ends, packed } = this.layer;
		if (cell < 0 || (cellMasks && !cellMasks.matches(cell, mask))) {
			return;
		}
		const { masks } = this.layer.rows;
		const end = ends[cell];
		if (!marks) {
			for (let i = offsets[cell]; i < end; i++) {
				const row = gridRow(packed[i]);
				if (masks[row] & mask) {
					this.#rayEntry(row, ray, base, out, hit);
				}
			}
			return;
		}
		const sequence = this.#raySequence;
		for (let i = offsets[cell]; i < end; i++) {
			const row = gridRow(packed[i]);
			if (marks[row] !== sequence && masks[row] & mask) {
				marks[row] = sequence;
				this.#rayEntry(row, ray, base, out, hit);
			}
		}
	}

	/**
	 * Tests a single published entry against the ray and either appends its intersection or updates
	 * the nearest hit accumulator.
	 */
	#rayEntry(row: number, ray: Ray3, base: number, out?: RayResultBuffer, hit?: RayHit): void {
		const { bounds } = this.layer.rows;
		const distance = rayDistance(
			ray,
			bounds.minX[row],
			bounds.minY[row],
			bounds.minZ[row],
			bounds.maxX[row],
			bounds.maxY[row],
			bounds.maxZ[row],
			Math.min(ray.maxDistance, hit?.distance ?? Infinity)
		);
		if (!Number.isFinite(distance)) {
			return;
		}
		if (out) {
			out.reserve(out.count + 1);
			out.handles[out.count] = base + row;
			out.distances[out.count++] = distance;
		} else if (hit && distance <= hit.distance) {
			hit.handle = base + row;
			hit.distance = distance;
		}
	}
}
