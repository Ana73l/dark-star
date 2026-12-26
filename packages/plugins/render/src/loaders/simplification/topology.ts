import { VERTEX_FLOATS } from '../../model';

const TRIANGLE_SIZE = 3;
const HASH_X = 0x9e37_79b1;
const HASH_Y = 0x85eb_ca77;
const HASH_Z = 0xc2b2_ae3d;

/** Maximum fractional change in the area of a boundary point's incident faces. */
const MAX_BORDER_AREA_CHANGE = 0.1;

/**
 * @internal
 *
 * Returns twice the area of a triangle in either source or normalized coordinates.
 * The factor of two cancels when comparing areas before and after a collapse.
 *
 * @param p - Vertex data containing XYZ at each supplied offset.
 * @param a - Float offset of the first vertex.
 * @param b - Float offset of the second vertex.
 * @param c - Float offset of the third vertex.
 */
export const doubleArea = (
	p: Float32Array | Float64Array,
	a: number,
	b: number,
	c: number
): number => {
	const x = p[b] - p[a];
	const y = p[b + 1] - p[a + 1];
	const z = p[b + 2] - p[a + 2];
	const u = p[c] - p[a];
	const v = p[c + 1] - p[a + 1];
	const w = p[c + 2] - p[a + 2];
	const nx = y * w - z * v;
	const ny = z * u - x * w;
	const nz = x * v - y * u;

	return Math.sqrt(nx * nx + ny * ny + nz * nz);
};

/**
 * @internal
 *
 * Groups source vertices that occupy exactly the same position.
 *
 * @remarks
 * Two rows on opposite sides of a UV seam can have different attributes
 * while describing one geometric point. The first row at that position
 * becomes the point key. Hash collisions are resolved by comparing all three
 * coordinates, with positive and negative zero treated as equal.
 *
 * @param vertices - Interleaved vertex rows in the renderer's packed layout.
 * @returns A point key for every source row, including rows outside the index list.
 */
export const positionRemap = (vertices: Float32Array): Uint32Array<ArrayBuffer> => {
	const count = vertices.length / VERTEX_FLOATS;
	const bits = new Uint32Array(vertices.buffer, vertices.byteOffset, vertices.length);
	const slots = new Uint32Array(2 ** Math.ceil(Math.log2(count * 2)));
	const mask = slots.length - 1;
	const result = new Uint32Array(count);

	for (let row = 0; row < count; row++) {
		const i = row * VERTEX_FLOATS;
		const x = vertices[i];
		const y = vertices[i + 1];
		const z = vertices[i + 2];
		const hash =
			Math.imul(x ? bits[i] : 0, HASH_X) ^
			Math.imul(y ? bits[i + 1] : 0, HASH_Y) ^
			Math.imul(z ? bits[i + 2] : 0, HASH_Z);
		let slot = (hash ^ (hash >>> 16)) & mask;

		while (slots[slot]) {
			const j = (slots[slot] - 1) * VERTEX_FLOATS;
			if (vertices[j] === x && vertices[j + 1] === y && vertices[j + 2] === z) {
				break;
			}
			slot = (slot + 1) & mask;
		}

		slots[slot] ||= row + 1;
		result[row] = slots[slot] - 1;
	}

	return result;
};

/**
 * @internal
 *
 * Finds the next corner in a triangle's winding order.
 *
 * @param i - Offset of a corner in the triangle list.
 * @returns The next index offset, wrapping from the third corner to the first.
 */
export const following = (i: number): number => (i % TRIANGLE_SIZE === 2 ? i - 2 : i + 1);

/**
 * @internal
 *
 * Finds the previous corner in a triangle's winding order.
 *
 * @param i - Offset of a corner in the triangle list.
 * @returns The previous index offset, wrapping from the first corner to the third.
 */
export const preceding = (i: number): number => (i % TRIANGLE_SIZE === 0 ? i + 2 : i - 1);

/**
 * Measures how far the removed point would lie from a surviving triangle.
 *
 * @remarks
 * Moving one vertex leaves the opposite edge fixed. A nonpositive dot
 * product between the old and new face normals rejects a degenerate face
 * or a turn of at least 90 degrees. For an accepted face, the closest point
 * can lie on an edge when the projection falls outside the triangle. Checking
 * the finite surface protects thin features whose tip lies close to the plane.
 *
 * @param p - Normalized position triples shared by all faces.
 * @param from - Float offset of the point being removed.
 * @param to - Float offset of its proposed replacement.
 * @param a - Float offset of the first endpoint of the fixed edge.
 * @param b - Float offset of the second endpoint of the fixed edge.
 * @returns Squared distance to the new triangle, or `-1` for an unsafe turn.
 */
const faceError = (p: Float64Array, from: number, to: number, a: number, b: number): number => {
	const x = p[a];
	const y = p[a + 1];
	const z = p[a + 2];
	const ux = p[b] - x;
	const uy = p[b + 1] - y;
	const uz = p[b + 2] - z;
	const vx = p[from] - x;
	const vy = p[from + 1] - y;
	const vz = p[from + 2] - z;
	const wx = p[to] - x;
	const wy = p[to + 1] - y;
	const wz = p[to + 2] - z;

	const nx = uy * wz - uz * wy;
	const ny = uz * wx - ux * wz;
	const nz = ux * wy - uy * wx;
	const dot = (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz;
	if (dot <= 0) {
		return -1;
	}

	// Plane error alone misses the apex of a long, thin feature. The projection
	// has to land on the finite triangle, or the nearest point lies on an edge.
	const area = nx * nx + ny * ny + nz * nz;
	const side = (vy * wz - vz * wy) * nx + (vz * wx - vx * wz) * ny + (vx * wy - vy * wx) * nz;
	if (side >= 0 && side + dot <= area) {
		const distance = vx * nx + vy * ny + vz * nz;
		return (distance * distance) / area;
	}

	return Math.min(segmentError(p, from, a, to), segmentError(p, from, b, to));
};

/**
 * @internal
 *
 * Measures the squared distance from a position to a finite edge.
 *
 * @remarks
 * Clamping the projection includes the endpoints. Coincident endpoints
 * reduce the calculation to the distance from the first endpoint.
 *
 * @param p - Buffer of normalized XYZ triples.
 * @param v - Float offset of the position being tested.
 * @param a - Float offset of the first endpoint.
 * @param b - Float offset of the second endpoint.
 * @returns Squared distance in normalized model coordinates.
 */
export const segmentError = (p: Float64Array, v: number, a: number, b: number): number => {
	const x = p[v] - p[a];
	const y = p[v + 1] - p[a + 1];
	const z = p[v + 2] - p[a + 2];
	const dx = p[b] - p[a];
	const dy = p[b + 1] - p[a + 1];
	const dz = p[b + 2] - p[a + 2];
	const length = dx * dx + dy * dy + dz * dz;
	const t = length ? (x * dx + y * dy + z * dz) / length : 0;
	const s = Math.min(1, Math.max(0, t));

	return (x - s * dx) ** 2 + (y - s * dy) ** 2 + (z - s * dz) ** 2;
};

/**
 * @internal
 *
 * Tracks the faces incident on each geometric point during mesh reduction.
 *
 * @remarks
 * A corner is an offset in `indices`. Its value identifies a source vertex row,
 * and `points[row]` identifies the position shared by coincident rows. This
 * distinction lets the reducer walk across a texture seam while retaining the
 * normal and UV coordinates on each side.
 *
 * After a batch of collapses, {@link Topology.rebuild} reconstructs the
 * adjacency lists from the surviving triangles. Corner offsets are valid only
 * until the next compaction. Point keys stay stable across all levels.
 */
export class Topology {
	/** First incident corner per point, or `-1` when no triangle references it. */
	public readonly head: Int32Array;

	/** Next corner at the same point, or `-1` at the end of the incident face list. */
	public readonly next: Int32Array;

	/**
	 * For each outgoing edge, the corner at the same point in the face that
	 * traverses the edge in reverse. An open edge has no partner and stores
	 * `-1`. Only defined for unlocked source points.
	 */
	public readonly reverse: Int32Array;

	/**
	 * First corner of an open fan plus one, or zero for an interior point.
	 * Its preceding row and the last corner's following row are the two
	 * neighbors on the outline. Omitted when borders must stay fixed.
	 */
	public readonly border?: Int32Array;

	/** Flags unlocked points referenced through more than one vertex row. */
	public readonly split: Uint8Array;

	/**
	 * Flags points that must survive every subsequent reduction. A locked point
	 * can still receive a neighboring vertex when the collapse passes the checks.
	 */
	public readonly locked: Uint8Array;

	/**
	 * @private
	 *
	 * Temporary point lookup shared by edge pairing and common-neighbor checks.
	 * Each traversal clears the entries it used before the next point is visited.
	 */
	readonly #neighbors: Int32Array;

	/**
	 * @private
	 *
	 * Normalized XYZ triples used to check winding and distance to surviving faces.
	 */
	readonly #positions: Float64Array;

	/**
	 * Builds the initial adjacency lists and applies skinning locks to shared points.
	 *
	 * @param points - Original vertex row to shared position key mapping.
	 * @param indices - Mutable triangle list containing welded vertex rows.
	 * @param positions - Normalized XYZ triples addressed by the point keys.
	 * @param locks - Rows with incompatible skin influences, or `null` when none conflict.
	 * @param open - Whether to consider collapses along simple open outlines.
	 */
	public constructor(
		/** Stable position key for each source vertex row. */
		public readonly points: Uint32Array,

		/** Mutable triangle list. Only the prefix supplied to `rebuild` is active. */
		public readonly indices: Uint32Array,
		positions: Float64Array,
		locks: Uint8Array | null,
		open = false
	) {
		this.#positions = positions;
		this.head = new Int32Array(points.length);
		this.next = new Int32Array(indices.length);
		this.reverse = new Int32Array(indices.length);
		if (open) {
			this.border = new Int32Array(points.length);
		}
		this.split = new Uint8Array(points.length);
		this.locked = new Uint8Array(points.length);
		this.#neighbors = new Int32Array(points.length);
		if (locks) {
			for (const row of indices) {
				if (locks[row]) {
					this.locked[points[row]] = 1;
				}
			}
		}

		this.rebuild(indices.length);
	}

	/**
	 * Reconstructs adjacency after the triangle list has been compacted.
	 *
	 * @remarks
	 * Around an interior point the reverse edges form one cycle. A simple
	 * border instead has one unmatched incoming edge and one unmatched
	 * outgoing edge. Walking between them must visit every incident face.
	 * Duplicate edges, disconnected fans and split rows on an outline stay
	 * locked for all later levels.
	 *
	 * @param length - Number of active indices, in complete triples from the start of the buffer.
	 */
	public rebuild(length: number): void {
		const { head, next, indices, points, border } = this;
		head.fill(-1);
		border?.fill(0);
		for (let i = 0; i < length; i++) {
			const point = points[indices[i]];
			next[i] = head[point];
			head[point] = i;
		}

		// Record the source corner of the opposite face across every outgoing
		// edge. A locked point is never considered as a collapse source.
		const neighbors = this.#neighbors;
		for (let point = 0, count = head.length; point < count; point++) {
			const start = head[point];
			if (start < 0 || this.locked[point]) {
				continue;
			}

			let degree = 0;
			this.split[point] = 0;
			for (let i = start; i >= 0; i = next[i]) {
				const incoming = points[indices[preceding(i)]];
				if (incoming === point || neighbors[incoming]) {
					this.locked[point] = 1;
				}

				neighbors[incoming] = i + 1;
				if (indices[i] !== indices[start]) {
					this.split[point] = 1;
				}
				degree++;
			}

			let open = false;
			for (let i = start; i >= 0; i = next[i]) {
				const outgoing = points[indices[following(i)]];
				const partner = neighbors[outgoing];
				this.reverse[i] = partner - 1;
				if (partner <= 0) {
					if (open || !border || this.split[point] || partner < 0) {
						this.locked[point] = 1;
					}
					open = true;
				}
				// A repeated outgoing edge must not be mistaken for an open one.
				neighbors[outgoing] = border ? -1 : 0;
			}

			let first = -1;
			if (border || this.locked[point]) {
				for (let i = start; i >= 0; i = next[i]) {
					const incoming = points[indices[preceding(i)]];
					if (neighbors[incoming] > 0) {
						first = i;
					}
					neighbors[incoming] = 0;
					neighbors[points[indices[following(i)]]] = 0;
				}
			}
			if (this.locked[point]) {
				continue;
			}
			if (open && border) {
				for (let i = first; i >= 0; i = this.reverse[i]) {
					degree--;
				}
				if (degree === 0) {
					border[point] = first + 1;
				} else {
					this.locked[point] = 1;
				}
				continue;
			}

			// Two sheets can meet at a single point even if every edge pairs up.
			// A manifold interior vertex has exactly one closed fan of faces.
			let end = this.reverse[start];
			while (end !== start) {
				end = this.reverse[end];
				degree--;
			}
			if (degree !== 1) {
				this.locked[point] = 1;
			}
		}
	}

	/**
	 * Checks whether collapsing a directed edge would preserve the local surface.
	 *
	 * @remarks
	 * An interior move removes two faces and a border move removes one.
	 * Every surviving face must keep its orientation within the allowed angle,
	 * and at least one must stay close to the old position. A boundary move
	 * must also preserve local area so thin strips retain their width.
	 * Additional common neighbors would pinch the surface, while closing a
	 * tetrahedron this way would leave two overlapping faces.
	 *
	 * @param from - Unlocked point to remove from the current adjacency lists.
	 * @param to - Adjacent point that would replace it.
	 * @param limit - Maximum squared distance in normalized coordinates.
	 * @returns Whether the edge passes the geometric and connectivity checks.
	 */
	public permits(from: number, to: number, limit: number): boolean {
		const { head, next, indices, points } = this;
		const neighbors = this.#neighbors;
		const first = this.border?.[from] ?? 0;
		if (this.locked[from] || (first && !this.border?.[to])) {
			return false;
		}
		let before = 0;
		let after = 0;
		let opposite = -1;
		let other = -1;
		let degree = 0;
		let closest = Infinity;
		for (let i = head[from]; i >= 0; i = next[i]) {
			const a = points[indices[following(i)]];
			const b = points[indices[preceding(i)]];
			if (first) {
				before += doubleArea(this.#positions, from * 3, a * 3, b * 3);
				after += doubleArea(this.#positions, to * 3, a * 3, b * 3);
			}
			if (a === to) {
				opposite = b;
			} else if (b === to) {
				other = a;
			} else {
				const error = faceError(this.#positions, from * 3, to * 3, a * 3, b * 3);
				if (error < 0) {
					return false;
				}
				closest = Math.min(closest, error);
			}
			degree++;
		}

		if (first && Math.abs(before - after) > before * MAX_BORDER_AREA_CHANGE) {
			return false;
		}
		if (closest === Infinity || closest > limit || opposite === other) {
			return false;
		}
		if (first ? opposite >= 0 && other >= 0 : opposite < 0 || other < 0) {
			return false;
		}

		// The first incoming neighbor of an open fan has no outgoing corner.
		if (first) {
			neighbors[points[indices[preceding(first - 1)]]] = 1;
		}
		for (let i = head[from]; i >= 0; i = next[i]) {
			neighbors[points[indices[following(i)]]] = 1;
		}

		let safe = true;
		for (let i = head[to]; i >= 0; i = next[i]) {
			const a = points[indices[following(i)]];
			const b = points[indices[preceding(i)]];
			if (
				(neighbors[a] && a !== opposite && a !== other) ||
				(neighbors[b] && b !== opposite && b !== other) ||
				(degree === 3 &&
					((a === opposite && b === other) || (a === other && b === opposite)))
			) {
				safe = false;
				break;
			}
		}

		for (let i = head[from]; i >= 0; i = next[i]) {
			neighbors[points[indices[following(i)]]] = 0;
		}

		if (first) {
			neighbors[points[indices[preceding(first - 1)]]] = 0;
		}

		return safe;
	}
}
