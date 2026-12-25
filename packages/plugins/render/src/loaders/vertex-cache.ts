import { VERTEX_FLOATS } from '../model';

import type { PackedGeometry } from './geometry';

/** Number of distinct vertices held by the FIFO model used to rank and compare orders. */
const CACHE_SIZE = 16;
const TRIANGLE_SIZE = 3;

/** Limit on unvisited faces inspected per cached vertex when choosing the next triangle. */
const MAX_NEIGHBORS = 16;

/** Number of distinct rows addressable by zero-based 16-bit indices. */
const UINT16_VERTEX_CAPACITY = 0x1_0000;

/**
 * @internal
 *
 * Marks a source row that no surviving triangle references.
 *
 * @remarks
 * Row zero is a valid destination. Separate streams such as joint indices
 * and weights must skip this sentinel when applying the geometry remap.
 */
export const UNUSED_VERTEX = 0xffff_ffff;

/**
 * Builds a candidate draw order that favors recently transformed vertices.
 *
 * @remarks
 * The search visits faces incident on the simulated FIFO cache and favors
 * vertices with few outstanding references. Bounding the search at each
 * vertex avoids repeatedly walking a large triangle fan. When the frontier
 * is empty, the first unvisited triangle starts the next group.
 *
 * @param indices - Source triangle list in draw order.
 * @param count - Number of addressable source vertices, including unused rows.
 * @returns A new index list with each triangle's winding and vertex IDs intact.
 */
const orderTriangles = (
	indices: Uint16Array | Uint32Array,
	count: number
): Uint32Array<ArrayBuffer> => {
	const length = indices.length;
	const head = new Int32Array(count).fill(-1);
	const next = new Int32Array(length);
	const remaining = new Uint32Array(count);
	for (let i = length - 1; i >= 0; i--) {
		const v = indices[i];
		next[i] = head[v];
		head[v] = i;
		remaining[v]++;
	}

	const result = new Uint32Array(length);
	const emitted = new Uint8Array(length / TRIANGLE_SIZE);
	const cache = new Uint32Array(CACHE_SIZE);
	const cached = new Uint8Array(count);
	let clock = 0;
	let first = 0;
	for (let at = 0; at < length; at += TRIANGLE_SIZE) {
		let best = -1;
		let high = 0;
		for (let slot = 0, end = Math.min(clock, CACHE_SIZE); slot < end; slot++) {
			const vertex = cache[slot];
			let previous = -1;
			let scanned = 0;
			for (let i = head[vertex]; i >= 0 && scanned < MAX_NEIGHBORS; i = next[i]) {
				const triangle = Math.floor(i / TRIANGLE_SIZE);
				if (emitted[triangle]) {
					if (previous < 0) {
						head[vertex] = next[i];
					} else {
						next[previous] = next[i];
					}
					continue;
				}

				previous = i;
				scanned++;
				const start = triangle * TRIANGLE_SIZE;
				const a = indices[start];
				const b = indices[start + 1];
				const c = indices[start + 2];
				const score =
					cached[a] +
					cached[b] +
					cached[c] +
					1 / remaining[a] +
					1 / remaining[b] +
					1 / remaining[c];
				if (score > high) {
					high = score;
					best = triangle;
				}
			}
		}

		if (best < 0) {
			while (emitted[first]) {
				first++;
			}
			best = first;
		}

		emitted[best] = 1;
		for (let j = 0; j < TRIANGLE_SIZE; j++) {
			const v = indices[best * TRIANGLE_SIZE + j];
			result[at + j] = v;
			remaining[v]--;
			if (!cached[v]) {
				const slot = clock % CACHE_SIZE;
				if (clock >= CACHE_SIZE) {
					cached[cache[slot]] = 0;
				}
				cache[slot] = v;
				cached[v] = 1;
				clock++;
			}
		}
	}

	return result;
};

/**
 * Estimates repeated vertex transformations for a fixed-size FIFO cache.
 *
 * @remarks
 * Only a miss advances the insertion clock. The first use of every vertex
 * is unavoidable in any draw order, so the comparison counts only misses
 * that occur after a vertex has been evicted.
 *
 * @param indices - Triangle corners in the order to evaluate.
 * @param stamps - Zeroed scratch array with one insertion timestamp per vertex.
 * @returns Number of simulated misses beyond the first use of each vertex.
 */
const cacheMisses = (indices: Uint16Array | Uint32Array, stamps: Uint32Array): number => {
	let clock = CACHE_SIZE;
	let unique = 0;
	for (let i = 0, length = indices.length; i < length; i++) {
		const vertex = indices[i];
		const previous = stamps[vertex];
		if (!previous) {
			unique++;
		}

		if (clock - previous >= CACHE_SIZE) {
			stamps[vertex] = ++clock;
		}
	}

	// Every used vertex must be transformed at least once in either order.
	return clock - CACHE_SIZE - unique;
};

/**
 * @internal
 *
 * Packs referenced vertices in first-use order without changing triangle order.
 *
 * @remarks
 * The source rows stay intact. The supplied index list is renumbered in place
 * and reused for 32-bit output. When all destinations fit in 16 bits, the
 * result uses a narrower copy. Apply the same mapping to any separate joint
 * or weight streams so they stay aligned with the packed vertex rows.
 *
 * @param source - Original interleaved vertices, including unreferenced rows.
 * @param indices - Writable triangle list addressing the original vertices.
 * @returns Packed vertex bytes, vertex count, indices and a source-to-destination
 * remap. Unreferenced source rows map to {@link UNUSED_VERTEX}.
 */
export const compactGeometry = (
	source: Float32Array,
	indices: Uint32Array<ArrayBuffer>
): Pick<PackedGeometry, 'vertices' | 'vertexCount' | 'indices'> & { remap: Uint32Array } => {
	const remap = new Uint32Array(source.length / VERTEX_FLOATS).fill(UNUSED_VERTEX);
	let count = 0;
	for (let i = 0, length = indices.length; i < length; i++) {
		const row = indices[i];
		if (remap[row] === UNUSED_VERTEX) {
			remap[row] = count++;
		}
		indices[i] = remap[row];
	}

	const vertices = new Float32Array(count * VERTEX_FLOATS);
	for (let row = 0, length = remap.length; row < length; row++) {
		const target = remap[row];
		if (target === UNUSED_VERTEX) {
			continue;
		}

		for (let lane = 0; lane < VERTEX_FLOATS; lane++) {
			vertices[target * VERTEX_FLOATS + lane] = source[row * VERTEX_FLOATS + lane];
		}
	}

	return {
		remap,
		vertices: new Uint8Array(vertices.buffer),
		vertexCount: count,
		indices: count <= UINT16_VERTEX_CAPACITY ? Uint16Array.from(indices) : indices
	};
};

/**
 * @internal
 *
 * Reorders independent triangles when doing so improves estimated vertex reuse.
 *
 * @remarks
 * Both orders are evaluated against the same FIFO cache model. A candidate
 * must reduce repeated misses before the loader copies any vertex data.
 * Renumbering the winning order by first use preserves the measured reuse.
 * The estimate guides ordering and does not predict a specific GPU's timing.
 *
 * Only use this for materials whose draw order can change. Any vertex
 * streams stored outside the packed buffer must follow the returned remap.
 *
 * @param vertices - Packed source rows, left unchanged.
 * @param indices - Original triangle list, left unchanged even when reordered.
 * @returns Compact geometry and its row remap, or `undefined` when the source
 * fits in the cache, has no repeated misses or performs at least as well.
 */
export const optimizeVertexCache = (vertices: Float32Array, indices: Uint16Array | Uint32Array) => {
	const count = vertices.length / VERTEX_FLOATS;
	if (count <= CACHE_SIZE || indices.length <= CACHE_SIZE) {
		return undefined;
	}

	const stamps = new Uint32Array(count);
	const before = cacheMisses(indices, stamps);
	if (!before) {
		return undefined;
	}

	// Renumbering cannot change cache hits. Only compact the winning order.
	const candidate = orderTriangles(indices, count);
	if (cacheMisses(candidate, stamps.fill(0)) >= before) {
		return undefined;
	}

	return compactGeometry(vertices, candidate);
};
