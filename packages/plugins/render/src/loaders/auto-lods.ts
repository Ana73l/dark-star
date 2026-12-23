import { assert } from '@dark-star/ecs';
import type { AutoLodLevel, LodLevel } from '@dark-star/graphics';

import {
	IndexFormat,
	modelBytes,
	VERTEX_FLOATS,
	type ModelAsset,
	type ModelPrimitive
} from '../model';

import { bindGeometry } from './geometry';

const POSITION_SIZE = 3;
const TRIANGLE_SIZE = 3;
const UINT16_VERTEX_CAPACITY = 0x1_0000;
const UNUSED_VERTEX = 0xffff_ffff;
const MAX_RELATIVE_ERROR = 0.125;
const PIXEL_ERROR = 2;
const DISTANCE_ERROR = 0.01;

// Packed position already contributes to the geometric error. Include normals,
// both UV sets and RGBA in the appearance error without deinterleaving the buffer.
const ATTRIBUTE_WEIGHTS = [0, 0, 0, 0.5, 0.5, 0.5, 1, 1, 1, 1, 1, 1, 1, 1];

const indexCount = (primitive: ModelPrimitive): number =>
	primitive.indices?.count ?? primitive.vertexCount;

const canSimplify = (primitive: ModelPrimitive): boolean =>
	!primitive.joints &&
	!primitive.weights &&
	!primitive.morphTargets.length &&
	indexCount(primitive) > TRIANGLE_SIZE;

/**
 * Weld identical corners so triangle soup and expanded flat-shaded geometry
 * have adjacency. At each position keep separate representatives for seams
 * in the normals, UVs or colors. The original buffers stay immutable.
 */
const weld = (vertices: Float32Array, representatives: Uint32Array): void => {
	const next = new Uint32Array(representatives.length);

	for (let row = 0; row < representatives.length; row++) {
		let other = representatives[row];
		if (row === other) {
			continue;
		}

		const start = row * VERTEX_FLOATS;
		while (true) {
			const offset = other * VERTEX_FLOATS;
			let lane = POSITION_SIZE;
			while (lane < VERTEX_FLOATS && vertices[start + lane] === vertices[offset + lane]) {
				lane++;
			}
			if (lane === VERTEX_FLOATS) {
				representatives[row] = other;
				break;
			}
			if (!next[other]) {
				next[other] = row;
				representatives[row] = row;
				break;
			}
			other = next[other];
		}
	}
};

/** Rebuild the triangle order against the welded vertices, including non-indexed input. */
const triangleIndices = (
	model: ModelAsset,
	primitive: ModelPrimitive,
	representatives: Uint32Array
): Uint32Array => {
	const { indices } = primitive;
	if (!indices) {
		return representatives;
	}

	const bytes = modelBytes(model, indices.data);
	const Index = indices.format === IndexFormat.Uint16 ? Uint16Array : Uint32Array;
	const source = new Index(bytes.buffer, bytes.byteOffset, indices.count);
	const result = new Uint32Array(source.length);
	for (let i = 0; i < source.length; i++) {
		result[i] = representatives[source[i]];
	}

	return result;
};

/**
 * Copy only referenced vertices in first-use order. Keeping every attribute
 * of each selected vertex preserves the layout expected by both GPU backends.
 */
const compactVertices = (source: Float32Array, remap: Uint32Array, count: number) => {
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

	return new Uint8Array(vertices.buffer);
};

/**
 * @internal
 *
 * Simplify each rigid primitive from the original mesh once per requested ratio.
 * The base model owns all generated levels. They share its materials, textures,
 * node hierarchy and conservative bounds, and reuse unchanged primitives.
 * Never remap vertices that have separate skin or morph streams.
 *
 * @returns Only levels that reduce geometry relative to the preceding level.
 */
export const generateLods = async (
	model: ModelAsset,
	targets: readonly AutoLodLevel[]
): Promise<LodLevel<ModelAsset>[]> => {
	if (!targets.length || !model.meshes.some((mesh) => mesh.primitives.some(canSimplify))) {
		return [];
	}

	const { MeshoptSimplifier: simplifier } = await import('meshoptimizer/simplifier');
	assert(simplifier.supported, 'Automatic LOD generation requires WebAssembly');
	await simplifier.ready;

	const buffers = model.buffers.slice();
	const levels = targets.map(() => ({
		...model,
		buffers,
		meshes: model.meshes.map((mesh) => ({ ...mesh, primitives: mesh.primitives.slice() }))
	}));
	const changed = new Uint8Array(levels.length);

	for (const [meshIndex, mesh] of model.meshes.entries()) {
		for (const [slot, primitive] of mesh.primitives.entries()) {
			if (!canSimplify(primitive)) {
				continue;
			}

			const bytes = modelBytes(model, primitive.vertices);
			const vertices = new Float32Array(
				bytes.buffer,
				bytes.byteOffset,
				primitive.vertexCount * VERTEX_FLOATS
			);
			const remap = simplifier.generatePositionRemap(vertices, VERTEX_FLOATS);
			weld(vertices, remap);
			const indices = triangleIndices(model, primitive, remap);
			let current = primitive;

			for (const [index, target] of targets.entries()) {
				const triangles = Math.max(
					1,
					Math.floor((indices.length / TRIANGLE_SIZE) * target.ratio)
				);
				const error =
					target.maxProjectedDiameter !== undefined
						? PIXEL_ERROR / target.maxProjectedDiameter
						: DISTANCE_ERROR / target.ratio;
				// Ignore vertices made unreachable by welding. Otherwise their coincident
				// positions look like extra seams and can prevent every edge collapse.
				const [reduced] = simplifier.simplifyWithAttributes(
					indices,
					vertices,
					VERTEX_FLOATS,
					vertices,
					VERTEX_FLOATS,
					ATTRIBUTE_WEIGHTS,
					null,
					triangles * TRIANGLE_SIZE,
					Math.min(error, MAX_RELATIVE_ERROR),
					['Sparse', 'LockBorder']
				);

				if (reduced.length && reduced.length < indexCount(current)) {
					const [order, count] = simplifier.compactMesh(reduced);
					current = bindGeometry(
						{
							vertices: compactVertices(vertices, order, count),
							vertexCount: count,
							indices:
								count <= UINT16_VERTEX_CAPACITY
									? Uint16Array.from(reduced)
									: reduced.slice(),
							hasVertexColors: primitive.hasVertexColors !== false,
							bounds: primitive.bounds
						},
						buffers,
						primitive.materialSlot
					);
					changed[index] = 1;
				}

				levels[index].meshes[meshIndex].primitives[slot] = current;
			}
		}
	}

	const result: LodLevel<ModelAsset>[] = [];
	for (const [index, level] of levels.entries()) {
		if (changed[index]) {
			result.push({ ...targets[index], model: level });
		}
	}

	return result;
};
