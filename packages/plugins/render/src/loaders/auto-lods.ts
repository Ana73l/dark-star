import { assert } from '@dark-star/ecs';
import type { AutoLodLevel, LodLevel } from '@dark-star/graphics';

import { modelAnimations } from '../animation/baked-bones';
import {
	AlphaMode,
	IndexFormat,
	modelBytes,
	VERTEX_FLOATS,
	type ModelAsset,
	type ModelPrimitive
} from '../model';

import { bindGeometry } from './geometry';
import {
	compactSkin,
	meshPalettes,
	sameInfluences,
	skinAttributes,
	type SkinStreams
} from './skin-lods';
import { compactGeometry, loadReorderMesh, optimizeVertexCache } from './vertex-cache';

const POSITION_SIZE = 3;
const TRIANGLE_SIZE = 3;
const MAX_RELATIVE_ERROR = 0.125;
const PIXEL_ERROR = 2;
// Poses sample a subset of the motion. Reserve a tighter error budget for
// bends between samples, including those on an otherwise flat surface.
const SKIN_PIXEL_ERROR = 0.25;
const DISTANCE_ERROR = 0.01;
const SMALL_DIAMETER = 48;
const DISTANT_DIAMETER = 16;
const MIN_SEAM_REDUCTION_TRIANGLES = 512;

// Packed position already contributes to the geometric error. Include normals,
// both UV sets and RGBA in the appearance error without deinterleaving the buffer.
const ATTRIBUTE_WEIGHTS = [0, 0, 0, 0.5, 0.5, 0.5, 1, 1, 1, 1, 1, 1, 1, 1];
const SMALL_WEIGHTS = ATTRIBUTE_WEIGHTS.map((weight) => weight * 0.5);
const DISTANT_WEIGHTS = ATTRIBUTE_WEIGHTS.map((weight) => weight * 0.25);

const indexCount = (primitive: ModelPrimitive): number =>
	primitive.indices?.count ?? primitive.vertexCount;

const canSimplify = (primitive: ModelPrimitive, hasPalette: boolean): boolean => {
	if (primitive.morphTargets.length || indexCount(primitive) <= TRIANGLE_SIZE) {
		return false;
	}

	const { joints, weights } = primitive;

	return (!joints && !weights) || (hasPalette && !!joints && !!weights);
};

/**
 * Weld identical corners so triangle soup and expanded flat-shaded geometry
 * have adjacency. At each position keep separate representatives for seams
 * in the normals, UVs, colors or skinning. Lock coincident corners with
 * different influences even when distant levels relax appearance seams.
 */
const weld = (vertices: Float32Array, representatives: Uint32Array, skin?: SkinStreams) => {
	const next = new Uint32Array(representatives.length);
	let locks: Uint8Array | null = null;

	for (let row = 0, count = representatives.length; row < count; row++) {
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
			if (skin && !sameInfluences(skin, row, other)) {
				locks ??= new Uint8Array(representatives.length);
				locks[row] = 1;
				locks[other] = 1;
			} else if (lane === VERTEX_FLOATS) {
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

	return locks;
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
	for (let i = 0, count = source.length; i < count; i++) {
		result[i] = representatives[source[i]];
	}

	return result;
};

/**
 * A new level costs a selection per instance even when it saves very little
 * geometry. Keep stricter seams for low-poly assets. Count across primitives
 * because a model with many materials still shares one LOD decision.
 */
const eligibleIndices = (model: ModelAsset, palettes?: Map<number, Set<number>>): number => {
	let indices = 0;
	for (const [index, mesh] of model.meshes.entries()) {
		for (const primitive of mesh.primitives) {
			if (canSimplify(primitive, !!palettes?.has(index))) {
				indices += indexCount(primitive);
			}
		}
	}

	return indices;
};

/**
 * Allow collapses across attribute seams only when the projected model is small.
 * The geometric error budget and open borders still constrain every collapse.
 * A distance threshold alone says nothing about the size of the image on screen.
 */
const simplification = (
	target: AutoLodLevel,
	relaxSeams: boolean,
	motion?: ReturnType<typeof skinAttributes>
) => {
	const diameter = target.maxProjectedDiameter;
	const permissive = relaxSeams && diameter !== undefined && diameter <= SMALL_DIAMETER;
	let weights = ATTRIBUTE_WEIGHTS;
	if (permissive) {
		weights = diameter <= DISTANT_DIAMETER ? DISTANT_WEIGHTS : SMALL_WEIGHTS;
	}

	if (motion) {
		// Distant levels may relax appearance seams, but still need to bend.
		weights = weights.slice(POSITION_SIZE, POSITION_SIZE + motion.appearance);
		while (weights.length < motion.stride) {
			weights.push(motion.weight);
		}
	}

	return { weights, permissive };
};

/**
 * @internal
 *
 * Simplify each eligible primitive from the original mesh once per requested ratio.
 * The base model owns all generated levels. They share its materials, textures,
 * node hierarchy and conservative bounds, and reuse unchanged primitives.
 * Baked skins reuse one set of displacement attributes across levels. Primitives
 * with morph targets and skins without a matching palette retain their source data.
 *
 * @returns Only levels that reduce geometry relative to the preceding level.
 */
export const generateLods = async (
	model: ModelAsset,
	targets: readonly AutoLodLevel[]
): Promise<LodLevel<ModelAsset>[]> => {
	const animation = modelAnimations.get(model);
	const palettes = animation && meshPalettes(model, animation);
	const eligible = eligibleIndices(model, palettes);
	if (!targets.length || !eligible) {
		return [];
	}

	const { MeshoptSimplifier: simplifier } = await import('meshoptimizer/simplifier');
	assert(simplifier.supported, 'Automatic LOD generation requires WebAssembly');
	const [, reorder] = await Promise.all([simplifier.ready, loadReorderMesh()]);

	const buffers = model.buffers.slice();
	const levels = targets.map(() => ({
		...model,
		buffers,
		meshes: model.meshes.map((mesh) => ({ ...mesh, primitives: mesh.primitives.slice() }))
	}));
	const changed = new Uint8Array(levels.length);
	const relaxSeams = eligible >= MIN_SEAM_REDUCTION_TRIANGLES * TRIANGLE_SIZE;

	for (const [meshIndex, mesh] of model.meshes.entries()) {
		const offsets = palettes?.get(meshIndex);
		for (const [slot, primitive] of mesh.primitives.entries()) {
			if (!canSimplify(primitive, !!offsets)) {
				continue;
			}

			const bytes = modelBytes(model, primitive.vertices);
			const vertices = new Float32Array(
				bytes.buffer,
				bytes.byteOffset,
				primitive.vertexCount * VERTEX_FLOATS
			);
			const remap = simplifier.generatePositionRemap(vertices, VERTEX_FLOATS);
			const { joints, weights: influences } = primitive;
			const skin = joints && influences && { joints, weights: influences };
			const locks = weld(vertices, remap, skin);
			const indices = triangleIndices(model, primitive, remap);
			const alpha = model.materials[model.materialSlots[primitive.materialSlot]].alphaMode;
			const motion =
				skin && animation && offsets && skinAttributes(vertices, skin, animation, offsets);
			const pixelError = skin ? SKIN_PIXEL_ERROR : PIXEL_ERROR;
			let current = primitive;

			for (const [index, target] of targets.entries()) {
				const triangles = Math.max(
					1,
					Math.floor((indices.length / TRIANGLE_SIZE) * target.ratio)
				);
				const error =
					target.maxProjectedDiameter !== undefined
						? pixelError / target.maxProjectedDiameter
						: (DISTANCE_ERROR * (pixelError / PIXEL_ERROR)) / target.ratio;
				const { weights, permissive } = simplification(
					target,
					relaxSeams && alpha === AlphaMode.Opaque,
					motion
				);

				// Ignore vertices made unreachable by welding. Otherwise their coincident
				// positions look like extra seams and can prevent every edge collapse.
				const [reduced] = simplifier.simplifyWithAttributes(
					indices,
					vertices,
					VERTEX_FLOATS,
					motion?.attributes ?? vertices,
					motion?.stride ?? VERTEX_FLOATS,
					weights,
					locks,
					triangles * TRIANGLE_SIZE,
					Math.min(error, MAX_RELATIVE_ERROR),
					permissive ? ['Sparse', 'LockBorder', 'Permissive'] : ['Sparse', 'LockBorder']
				);

				if (reduced.length && reduced.length < indexCount(current)) {
					let streams =
						reorder && alpha !== AlphaMode.Blend
							? optimizeVertexCache(vertices, reduced, reorder)
							: undefined;
					if (!streams) {
						const [order, count] = simplifier.compactMesh(reduced);
						streams = compactGeometry(vertices, reduced, order, count);
					}

					current = bindGeometry(
						{
							...streams,
							hasVertexColors: primitive.hasVertexColors !== false,
							bounds: primitive.bounds
						},
						buffers,
						primitive.materialSlot
					);
					if (skin) {
						current = {
							...current,
							...compactSkin(skin, streams.remap, streams.vertexCount)
						};
					}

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
