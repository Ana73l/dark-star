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
import { Simplifier } from './simplification/simplifier';
import { positionRemap } from './simplification/topology';
import { compactGeometry, optimizeVertexCache } from './vertex-cache';

const POSITION_SIZE = 3;
const TRIANGLE_SIZE = 3;

/** Upper bound on the error budget as a fraction of the longest primitive extent. */
const MAX_RELATIVE_ERROR = 0.125;

/** Nominal pixel budget converted to a relative error using the projected diameter. */
const PIXEL_ERROR = 2;

/** Tighter budget for skinned surfaces because a joint may bend between sampled poses. */
const SKIN_PIXEL_ERROR = 0.25;

/** Base relative error for distance thresholds, scaled inversely with the target ratio. */
const DISTANCE_ERROR = 0.01;

/** Largest projected diameter in pixels at which eligible opaque meshes may relax seams. */
const SMALL_DIAMETER = 48;

/** Projected diameter in pixels at which the appearance weight drops a second time. */
const DISTANT_DIAMETER = 16;

/** Minimum number of eligible triangles across the model before relaxing attribute seams. */
const MIN_SEAM_REDUCTION_TRIANGLES = 512;

/**
 * Channel scales in packed vertex order for position, normal, UV0, UV1 and RGBA.
 * The position scales are zero because the face planes already measure geometry.
 */
const ATTRIBUTE_WEIGHTS = [0, 0, 0, 0.25, 0.25, 0.25, 1, 1, 1, 1, 1, 1, 1, 1];

/**
 * Counts the triangle corners in an indexed or expanded primitive.
 *
 * @param primitive - Packed source geometry before reduction.
 * @returns Index count, or vertex count when each row represents one corner.
 */
const indexCount = (primitive: ModelPrimitive): number =>
	primitive.indices?.count ?? primitive.vertexCount;

/**
 * Checks whether the reducer can preserve a primitive's deformation data.
 *
 * @remarks
 * A skinned primitive needs both influence streams and a baked palette to
 * evaluate motion. Primitives with morph targets keep their source geometry
 * because their per-vertex deltas would need the same remapping as the mesh.
 *
 * @param primitive - Source geometry and any deformation streams.
 * @param hasPalette - Whether the mesh has a palette in the baked animation.
 * @returns Whether the primitive has multiple triangles and supported streams.
 */
const canSimplify = (primitive: ModelPrimitive, hasPalette: boolean): boolean => {
	if (primitive.morphTargets.length || indexCount(primitive) <= TRIANGLE_SIZE) {
		return false;
	}

	const { joints, weights } = primitive;

	return (!joints && !weights) || (hasPalette && !!joints && !!weights);
};

/**
 * Combines matching vertex rows while preserving attribute seams.
 *
 * @remarks
 * Expanded triangle lists can repeat a row for every face. Starting from the
 * shared position key, the search compares normals, both UV sets, color and
 * any skin influences. Different attributes keep separate rows. Conflicting
 * influences also lock the point because the rows can move apart during animation.
 *
 * @param vertices - Interleaved source rows in the renderer's packed layout.
 * @param representatives - Copy of the position keys, rewritten in place to
 * refer to the first row with matching attributes at each position.
 * @param skin - Optional joint indices and weights in source vertex order.
 * @returns A mask of rows with conflicting influences, or `null` if none were found.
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

/**
 * Maps the original triangle corners to their welded vertex rows.
 *
 * @param model - Owner of the primitive's source index buffer.
 * @param primitive - Indexed or expanded triangle geometry.
 * @param representatives - Writable mapping from original rows to welded rows.
 * @returns A mutable triangle list in draw order. Expanded geometry reuses
 * `representatives` directly because each source row already describes one corner.
 */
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
 * Counts the corners that can participate in automatic LOD generation.
 *
 * @remarks
 * Material boundaries can split a detailed model into many small primitives.
 * The combined count determines whether the model has enough geometry to
 * justify relaxing attribute seams at small projected sizes.
 *
 * @param model - Source asset containing the complete set of meshes.
 * @param palettes - Baked palette offsets grouped by mesh index, when available.
 * @returns Total index count across eligible primitives, including expanded faces.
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
 * Chooses the seam policy and appearance weight for a reduction target.
 *
 * @remarks
 * Only a screen-space threshold bounds the model's size in the image.
 * Distance-based levels therefore keep strict seams at every distance.
 * Relaxing a seam still leaves the geometric and skinning checks in force.
 *
 * @param target - Projected diameter in pixels or distance in world units.
 * @param relaxSeams - Whether model complexity and the material allow relaxation.
 * @returns Seam permissions and the multiplier applied to appearance differences.
 */
const simplification = (target: AutoLodLevel, relaxSeams: boolean) => {
	const diameter = target.maxProjectedDiameter;
	const permissive = relaxSeams && diameter !== undefined && diameter <= SMALL_DIAMETER;
	const appearanceWeight = !permissive ? 1 : diameter <= DISTANT_DIAMETER ? 0.25 : 0.5;

	return { appearanceWeight, permissive };
};

/**
 * Pairs each vertex channel with its contribution to the reduction cost.
 *
 * @remarks
 * Rigid meshes reuse the interleaved buffer with zero position weights because
 * the face planes already measure geometry. When poses are available, the
 * sampled buffer begins with appearance channels and ends with XYZ displacements
 * for each pose. Its weights must follow that same ordering.
 *
 * @param vertices - Packed geometry in source row order.
 * @param motion - Optional appearance and displacement data from `skinAttributes`.
 * @returns Attribute values, row stride, appearance width and per-channel weights.
 */
const attributes = (vertices: Float32Array, motion?: ReturnType<typeof skinAttributes>) => {
	if (motion) {
		const weights = ATTRIBUTE_WEIGHTS.slice(POSITION_SIZE, POSITION_SIZE + motion.appearance);
		while (weights.length < motion.stride) {
			weights.push(motion.weight);
		}

		return {
			values: motion.attributes,
			stride: motion.stride,
			appearance: motion.appearance,
			weights
		};
	}

	return {
		values: vertices,
		stride: VERTEX_FLOATS,
		appearance: VERTEX_FLOATS,
		weights: ATTRIBUTE_WEIGHTS
	};
};

/**
 * @internal
 *
 * Generates progressively simpler geometry for a model during asset loading.
 *
 * @remarks
 * Each eligible primitive has one reducer. The requested ratios refer to its
 * original triangle count, while each reduction starts from the preceding
 * level. A primitive that cannot shrink keeps its last geometry. A target
 * is omitted when no primitive changes, so level selection skips redundant
 * thresholds.
 *
 * Generated models share the node hierarchy, materials, textures and bounds
 * of the base asset. New vertex and index buffers belong to the generated
 * chain. Skinned primitives use sampled poses during reduction and retain
 * the surviving vertices' original influences. Blended primitives preserve
 * triangle order when their vertices are compacted.
 *
 * Rigid alpha masks can simplify along open outlines. Independent cutouts
 * share an area budget locally so removing small patches leaves the surviving
 * geometry inside the primitive's original bounds.
 *
 * @param model - Decoded or procedural model, with any requested bone animation
 * already baked so its poses are available to the reducer.
 * @param targets - Validated levels in decreasing order of triangle ratio,
 * using either projected diameters or distances throughout the chain.
 * @returns Generated models with their original thresholds, or an empty array
 * when no target yields a smaller mesh.
 */
export const generateLods = (
	model: ModelAsset,
	targets: readonly AutoLodLevel[]
): LodLevel<ModelAsset>[] => {
	const animation = modelAnimations.get(model);
	const palettes = animation && meshPalettes(model, animation);
	const eligible = eligibleIndices(model, palettes);
	if (!targets.length || !eligible) {
		return [];
	}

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
			const points = positionRemap(vertices);
			const remap = points.slice();
			const { joints, weights: influences } = primitive;
			const skin = joints && influences && { joints, weights: influences };
			const locks = weld(vertices, remap, skin);
			const indices = triangleIndices(model, primitive, remap);
			const alpha = model.materials[model.materialSlots[primitive.materialSlot]].alphaMode;
			const motion =
				skin && animation && offsets && skinAttributes(vertices, skin, animation, offsets);
			const pixelError = skin ? SKIN_PIXEL_ERROR : PIXEL_ERROR;
			const simplifier = new Simplifier(
				vertices,
				indices,
				points,
				locks,
				attributes(vertices, motion),
				!skin && alpha === AlphaMode.Mask ? primitive.bounds : undefined
			);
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
				const reduced = simplifier.reduce({
					target: triangles * TRIANGLE_SIZE,
					error: Math.min(error, MAX_RELATIVE_ERROR),
					...simplification(target, relaxSeams && alpha === AlphaMode.Opaque)
				});

				if (reduced) {
					const optimized =
						alpha !== AlphaMode.Blend && optimizeVertexCache(vertices, reduced);
					const streams = optimized || compactGeometry(vertices, reduced);
					simplifier.coverage?.apply(streams.vertices, streams.remap);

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
