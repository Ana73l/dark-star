import { VERTEX_FLOATS, type Bounds3 } from '../../model';
import { UNUSED_VERTEX } from '../vertex-cache';

import { doubleArea, following, preceding, type Topology } from './topology';

const AXES = 3;
const TRIANGLE_SIZE = 3;

/** Limit growth even when a distant level allows a large positional error. */
const MAX_SCALE = 2.5;

/** Three integer coordinates must fit exactly in a JavaScript number. */
const MAX_CELLS = 1 << 17;

/** Tracks the remaining surface and original area budget in a single cell. */
interface Group {
	area: number;
	represented: number;
	changed: boolean;
}

/** A connected cutout retains its original center throughout the LOD chain. */
interface Patch {
	readonly center: number[];
	readonly radius: number;
	readonly maxScale: number;
	area: number;
	represented: number;
	count: number;
	scale: number;
	group?: Group;
}

/**
 * @internal
 *
 * Preserves local surface area when reducing disconnected alpha-tested geometry.
 *
 * @remarks
 * A leaf or blade can have so few triangles that another edge collapse would
 * erase it. Nearby patches share an area budget instead. Removing a whole patch
 * transfers its area to the others without connecting their surfaces or mixing
 * their texture coordinates. Surface area approximates projected coverage across
 * viewing directions. Texture transparency and overlap can still change it.
 *
 * All work happens during asset loading. Each level receives its own compacted
 * positions so growth never accumulates on the source vertices.
 */
export class CutoutCoverage {
	/** @private Original interleaved positions, shared by every reduction. */
	readonly #vertices: Float32Array;

	/** @private Minimum primitive coordinates anchoring all spatial cells. */
	readonly #min: Bounds3['min'];

	/** @private Eligible patches in traversal order. */
	readonly #patches: Patch[] = [];

	/** @private Maps each participating vertex row to its connected patch. */
	readonly #rows: (Patch | undefined)[];

	/** @private Longest source dimension used to convert relative errors to model units. */
	readonly #extent: number;

	/**
	 * Walks each connected surface once, including coincident attribute rows.
	 * Closed surfaces, seams and non-manifold points exclude the entire patch
	 * because moving just one side could open a crack.
	 *
	 * @param mesh - Adjacency before the first edge collapse.
	 * @param vertices - Original packed rows used to measure area and bounds.
	 * @param bounds - Fixed primitive bounds shared by all generated levels.
	 */
	public constructor(mesh: Topology, vertices: Float32Array, bounds: Bounds3) {
		const { points, head, next, indices, border, locked, split } = mesh;
		const { min, max } = bounds;
		this.#vertices = vertices;
		this.#min = min;
		this.#extent = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
		this.#rows = new Array(points.length);
		const seen = new Uint8Array(points.length);
		const queue = new Uint32Array(points.length);

		for (let start = 0, length = points.length; start < length; start++) {
			if (seen[start] || head[start] < 0) {
				continue;
			}

			const low = [Infinity, Infinity, Infinity];
			const high = [-Infinity, -Infinity, -Infinity];
			let open = false;
			let fixed = false;
			let count = 1;
			queue[0] = start;
			seen[start] = 1;
			for (let i = 0; i < count; i++) {
				const point = queue[i];
				open ||= !!border?.[point];
				fixed ||= !!locked[point] || !!split[point];
				const offset = point * VERTEX_FLOATS;
				for (let axis = 0; axis < AXES; axis++) {
					const value = vertices[offset + axis];
					low[axis] = Math.min(low[axis], value);
					high[axis] = Math.max(high[axis], value);
				}
				for (let corner = head[point]; corner >= 0; corner = next[corner]) {
					const a = points[indices[following(corner)]];
					const b = points[indices[preceding(corner)]];
					if (!seen[a]) {
						seen[a] = 1;
						queue[count++] = a;
					}
					if (!seen[b]) {
						seen[b] = 1;
						queue[count++] = b;
					}
				}
			}

			if (!open || fixed) {
				continue;
			}

			let maxScale = MAX_SCALE;
			let squared = 0;
			for (let axis = 0; axis < AXES; axis++) {
				const half = (high[axis] - low[axis]) / 2;
				low[axis] += half;
				squared += half * half;
				if (half > 0) {
					const room = Math.min(max[axis] - low[axis], low[axis] - min[axis]);
					maxScale = Math.min(maxScale, room / half);
				}
			}

			const patch: Patch = {
				center: low,
				radius: Math.sqrt(squared),
				maxScale,
				area: 0,
				represented: 0,
				count: 0,
				scale: 1
			};
			this.#patches.push(patch);
			for (let i = 0; i < count; i++) {
				this.#rows[indices[head[queue[i]]]] = patch;
			}
		}

		this.#measure(indices, indices.length);
		for (const patch of this.#patches) {
			patch.represented = patch.area;
		}
	}

	/**
	 * Tries to meet the remaining triangle budget after safe edge collapses.
	 *
	 * @remarks
	 * Each cell's diagonal fits within the current positional error. Patches
	 * with little area per triangle are retired first. A group must retain
	 * enough surface to recover the lost area within the growth limit. Only
	 * patches with room for that growth inside the original bounds participate.
	 *
	 * @param indices - Active faces in source row order, compacted in place.
	 * @param length - Number of active corners after edge reduction.
	 * @param target - Requested number of corners for this level.
	 * @param error - Maximum displacement relative to the longest dimension.
	 * @returns Number of surviving corners, possibly above the requested budget.
	 */
	public reduce(indices: Uint32Array, length: number, target: number, error: number): number {
		const cells = Math.ceil(Math.sqrt(AXES) / error);
		if (!this.#patches.length || cells >= MAX_CELLS || !this.#extent) {
			return length;
		}

		this.#measure(indices, length);
		const groups = new Map<number, Group>();
		const candidates: Patch[] = [];
		const min = this.#min;
		// A planar patch can sit exactly on the high face of the last cell.
		const stride = cells + 1;
		const resolution = cells / this.#extent;
		const distance = error * this.#extent;
		for (const patch of this.#patches) {
			if (!patch.area || !patch.represented) {
				continue;
			}

			const change = distance / patch.radius;
			const limit = Math.min(patch.maxScale, 1 + change);
			patch.scale = Math.max(
				1 - change,
				Math.min(limit, Math.sqrt(patch.represented / patch.area))
			);
			if (length <= target || limit < MAX_SCALE) {
				continue;
			}

			const [x, y, z] = patch.center;
			const key =
				Math.floor((x - min[0]) * resolution) +
				stride *
					(Math.floor((y - min[1]) * resolution) +
						stride * Math.floor((z - min[2]) * resolution));
			let group = groups.get(key);
			if (!group) {
				group = { area: 0, represented: 0, changed: false };
				groups.set(key, group);
			}
			group.area += patch.area;
			group.represented += patch.represented;
			patch.group = group;
			candidates.push(patch);
		}

		candidates.sort((a, b) => a.area * b.count - b.area * a.count);
		let remaining = length;
		for (const patch of candidates) {
			if (remaining <= target) {
				break;
			}
			const group = patch.group!;
			const kept = group.area - patch.area;
			if (kept * MAX_SCALE * MAX_SCALE >= group.represented) {
				group.area = kept;
				group.changed = true;
				remaining -= patch.count;
				patch.represented = 0;
				patch.scale = 0;
			}
		}

		if (remaining === length) {
			return length;
		}
		for (const patch of candidates) {
			const group = patch.group!;
			if (patch.represented && group.changed) {
				patch.represented = group.represented * (patch.area / group.area);
				patch.scale = Math.sqrt(patch.represented / patch.area);
			}
		}

		let write = 0;
		for (let i = 0; i < length; i += TRIANGLE_SIZE) {
			if (this.#rows[indices[i]]?.scale === 0) {
				continue;
			}
			indices[write++] = indices[i];
			indices[write++] = indices[i + 1];
			indices[write++] = indices[i + 2];
		}

		return write;
	}

	/**
	 * Applies the current area's square-root scale to the packed output only.
	 * The uniform scale preserves triangle winding, normals and UV coordinates.
	 *
	 * @param bytes - Writable, compacted vertices for this level.
	 * @param remap - Original row to compacted row, including unused sentinels.
	 */
	public apply(bytes: Uint8Array, remap: Uint32Array): void {
		const data = new Float32Array(
			bytes.buffer,
			bytes.byteOffset,
			bytes.byteLength / Float32Array.BYTES_PER_ELEMENT
		);
		for (let row = 0, length = remap.length; row < length; row++) {
			const patch = this.#rows[row];
			if (!patch || patch.scale === 1 || remap[row] === UNUSED_VERTEX) {
				continue;
			}
			const offset = remap[row] * VERTEX_FLOATS;
			for (let axis = 0; axis < AXES; axis++) {
				const center = patch.center[axis];
				data[offset + axis] = center + (data[offset + axis] - center) * patch.scale;
			}
		}
	}

	/**
	 * @private
	 *
	 * Recomputes surface area from the surviving faces before applying any
	 * compensation. Each patch's represented area carries over between levels.
	 */
	#measure(indices: Uint32Array, length: number): void {
		for (const patch of this.#patches) {
			patch.area = 0;
			patch.count = 0;
		}
		for (let i = 0; i < length; i += TRIANGLE_SIZE) {
			const patch = this.#rows[indices[i]];
			if (patch) {
				patch.area += doubleArea(
					this.#vertices,
					indices[i] * VERTEX_FLOATS,
					indices[i + 1] * VERTEX_FLOATS,
					indices[i + 2] * VERTEX_FLOATS
				);
				patch.count += TRIANGLE_SIZE;
			}
		}
	}
}
