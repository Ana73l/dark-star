import type { MeshoptEncoder } from 'meshoptimizer/encoder' with { 'resolution-mode': 'import' };

import { VERTEX_FLOATS } from '../model';

import type { PackedGeometry } from './geometry';

const CACHE_SIZE = 16;
const UINT16_VERTEX_CAPACITY = 0x1_0000;

/** @internal Both meshoptimizer remaps mark unreferenced source rows with this index. */
export const UNUSED_VERTEX = 0xffff_ffff;

/** @internal The encoder rewrites triangle indices and returns an old-to-new vertex map. */
export type ReorderMesh = typeof MeshoptEncoder.reorderMesh;

/**
 * @internal
 *
 * Load the encoder only during mesh preparation. A renderer without WebAssembly
 * can still draw imported geometry in its original order.
 */
export const loadReorderMesh = async (): Promise<ReorderMesh | undefined> => {
	const { MeshoptEncoder: encoder } = await import('meshoptimizer/encoder');
	if (!encoder.supported) {
		return undefined;
	}

	try {
		await encoder.ready;
	} catch {
		// Browser policy can block WebAssembly compilation even when the API exists.
		return undefined;
	}

	return encoder.reorderMesh;
};

/**
 * Estimate repeated vertex transformations for a small FIFO cache. Only a miss
 * advances the insertion clock, so repeated references reuse a vertex until eviction.
 */
const cacheMisses = (indices: Uint16Array | Uint32Array, stamps: Uint32Array): number => {
	let clock = CACHE_SIZE;
	let unique = 0;
	for (let i = 0; i < indices.length; i++) {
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
 * Copy complete interleaved rows into first-use order, omitting unreferenced
 * vertices. The indices already address the new rows. Both rendering backends
 * can use the same compact streams without another conversion during upload.
 * Keep the old-to-new mapping until any separate joint streams are compacted.
 */
export const compactGeometry = (
	source: Float32Array,
	indices: Uint32Array,
	remap: Uint32Array,
	count: number
): Pick<PackedGeometry, 'vertices' | 'vertexCount' | 'indices'> & { remap: Uint32Array } => {
	const vertices = new Float32Array(count * VERTEX_FLOATS);
	for (let row = 0; row < remap.length; row++) {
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
		indices: count <= UINT16_VERTEX_CAPACITY ? Uint16Array.from(indices) : indices.slice()
	};
};

/**
 * @internal
 *
 * Group triangles that share vertices, then lay out their attributes in fetch
 * order. A candidate must improve estimated vertex reuse before it replaces the
 * original buffers. Only call this for order-independent geometry and apply
 * the returned remap to any separate vertex streams.
 *
 * @returns Replacement streams, or undefined when retaining the input order.
 */
export const optimizeVertexCache = (
	vertices: Float32Array,
	indices: Uint16Array | Uint32Array,
	reorder: ReorderMesh
) => {
	const count = vertices.length / VERTEX_FLOATS;
	if (count <= CACHE_SIZE || indices.length <= CACHE_SIZE) {
		return undefined;
	}

	const stamps = new Uint32Array(count);
	const before = cacheMisses(indices, stamps);
	if (!before) {
		return undefined;
	}

	// The encoder mutates its input, including when its result would be worse.
	const candidate = Uint32Array.from(indices);
	const [remap, used] = reorder(candidate, true, false);
	if (cacheMisses(candidate, stamps.fill(0)) >= before) {
		return undefined;
	}

	return compactGeometry(vertices, candidate, remap, used);
};
