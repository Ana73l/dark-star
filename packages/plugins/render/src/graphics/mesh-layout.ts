import {
	AlphaMode,
	modelBytes,
	VERTEX_FLOATS,
	type ModelAsset,
	type ModelPrimitive
} from '../model';
import { FLOAT32_BYTES, InstanceWinding, type PreparedPrimitive } from './frame';

export const MeshAttribute = {
	Position: 0,
	Normal: 1,
	Uv0: 2,
	Uv1: 3,
	Color: 4,
	Animation: 10,
	Joints: 11,
	Weights: 12
} as const;

/** @internal The smallest GPU layout that holds every active influence in a primitive. */
export const SkinLayout = {
	None: 0,
	Single: 1,
	Dual: 2,
	Full: 3
} as const;

export type SkinLayout = (typeof SkinLayout)[keyof typeof SkinLayout];

const INFLUENCES = 4;
const JOINTS_PER_WORD = FLOAT32_BYTES / Uint16Array.BYTES_PER_ELEMENT;
const SKIN_WIDTHS = [0, 1, 2, INFLUENCES] as const;

// The upper three bits distinguish rigid node animation and the four vertex
// layouts. Bits 18–28 include backend layout, pass and lighting variants.
const RIGID_ANIMATION = 1 << 29;
const SKIN_LAYOUT_SHIFT = 30;

export const MaterialTexture = {
	BaseColor: 0,
	MetallicRoughness: 1,
	Normal: 2,
	Occlusion: 3,
	Emissive: 4
} as const;

/**
 * @internal
 * Reject parallel UV derivatives when reconstructing a tangent frame. Comparing
 * the squared determinant with the product of the squared derivative lengths
 * tests the angle between them, independent of texture scale and pixel size.
 */
export const MIN_UV_SINE_SQUARED = 1e-12;

export interface MeshShader {
	readonly animated?: boolean;
	readonly influenceCount: (typeof SKIN_WIDTHS)[SkinLayout];
	readonly key: number;
	readonly attributes: number;
	readonly textures: number;
	readonly secondaryUvs: number;
	readonly unlit: boolean;
	readonly tinted: boolean;
	readonly varyingWinding: boolean;
	readonly flipFrontFace: boolean;
	readonly doubleSided: boolean;
	readonly alpha: AlphaMode;
	readonly identityNode: boolean;
	readonly translationOnly?: boolean;
}

/**
 * Inspect each primitive once during upload. A generated level may need fewer
 * influences than its source. Weights can appear in any of the four glTF slots,
 * so a nonzero fourth slot alone does not require the full layout.
 */
const skinLayout = ({ animated, geometry }: PreparedPrimitive): SkinLayout => {
	const { weights, joints } = geometry;
	if (!animated || !weights || !joints) {
		return SkinLayout.None;
	}

	let layout: SkinLayout = SkinLayout.Single;
	for (let i = 0, end = weights.length; i < end; i += INFLUENCES) {
		const count =
			Number(weights[i] > 0) +
			Number(weights[i + 1] > 0) +
			Number(weights[i + 2] > 0) +
			Number(weights[i + 3] > 0);

		if (count > 2) {
			return SkinLayout.Full;
		}

		if (count === 2) {
			layout = SkinLayout.Dual;
		}
	}

	return layout;
};

/** The key captures pipeline state and shader code, leaving material values in uniforms. */
export const meshShader = (
	primitive: PreparedPrimitive,
	tinted: boolean,
	winding: InstanceWinding,
	layout = skinLayout(primitive)
): MeshShader => {
	const { unlit, doubleSided, alphaMode: alpha } = primitive.material;
	const textures = unlit
		? primitive.textureMask & (1 << MaterialTexture.BaseColor)
		: primitive.textureMask;
	const secondaryUvs = primitive.secondaryUvMask & textures;
	const color = primitive.geometry.hasVertexColors !== false;
	const needsFrontFace = !unlit || !doubleSided;
	const varyingWinding =
		needsFrontFace && (winding === InstanceWinding.Mixed || !!primitive.animated);
	const flipFrontFace =
		needsFrontFace &&
		!varyingWinding &&
		primitive.winding < 0 !== (winding === InstanceWinding.Mirrored);

	// A rigid node can share the same vertex buffer as a skinned node. Its
	// shader ignores joint data but its pipeline still needs the correct stride.
	const attributes =
		(1 << MeshAttribute.Position) |
		(Number(!unlit) << MeshAttribute.Normal) |
		(Number(textures !== secondaryUvs) << MeshAttribute.Uv0) |
		(Number(secondaryUvs !== 0) << MeshAttribute.Uv1) |
		(Number(color) << MeshAttribute.Color) |
		(Number(layout !== SkinLayout.None) << MeshAttribute.Joints) |
		(Number(layout === SkinLayout.Dual || layout === SkinLayout.Full) << MeshAttribute.Weights);

	const key =
		textures |
		(secondaryUvs << 5) |
		(Number(unlit) << 10) |
		(Number(color) << 11) |
		(Number(tinted) << 12) |
		(Number(varyingWinding) << 13) |
		(Number(flipFrontFace) << 14) |
		(Number(doubleSided) << 15) |
		(alpha << 16) |
		(Number(primitive.identityNode) << 20) |
		(primitive.animated && !primitive.skinned ? RIGID_ANIMATION : 0) |
		(layout << SKIN_LAYOUT_SHIFT);

	return {
		key,
		animated: primitive.animated,
		influenceCount: primitive.skinned ? SKIN_WIDTHS[layout] : 0,
		attributes,
		textures,
		secondaryUvs,
		unlit,
		tinted,
		varyingWinding,
		flipFrontFace,
		doubleSided,
		identityNode: primitive.identityNode,
		alpha
	};
};

const sourceFields = [
	{ width: 3, offset: 0 },
	{ width: 3, offset: 3 },
	{ width: 2, offset: 6 },
	{ width: 2, offset: 8 },
	{ width: 4, offset: 10 }
] as const;

export interface VertexLayout {
	readonly influences: SkinLayout;
	readonly buffer: {
		readonly arrayStride: number;
		readonly attributes: readonly {
			shaderLocation: number;
			offset: number;
			format: string;
			width: number;
		}[];
	};
	readonly lanes: readonly number[];
}

const vertexLayouts = new Map<number, VertexLayout>();

export const vertexLayout = (
	mask: number,
	influences: SkinLayout = SkinLayout.None
): VertexLayout => {
	const key = mask | (influences << SKIN_LAYOUT_SHIFT);
	const cached = vertexLayouts.get(key);

	if (cached) {
		return cached;
	}

	const attributes: { shaderLocation: number; offset: number; format: string; width: number }[] =
		[];
	const lanes: number[] = [];

	for (const [location, field] of sourceFields.entries()) {
		if ((mask & (1 << location)) === 0) {
			continue;
		}

		attributes.push({
			shaderLocation: location,
			offset: lanes.length * FLOAT32_BYTES,
			format: 'float32x' + field.width,
			width: field.width
		});

		for (let lane = 0; lane < field.width; lane++) {
			lanes.push(field.offset + lane);
		}
	}

	let stride = lanes.length;

	if (influences) {
		// WebGPU exposes 16-bit integers in pairs. A single joint uses the
		// first half of a word and has an implicit normalized weight of one.
		const width = Math.max(JOINTS_PER_WORD, SKIN_WIDTHS[influences]);
		attributes.push({
			shaderLocation: MeshAttribute.Joints,
			offset: stride * FLOAT32_BYTES,
			format: 'uint16x' + width,
			width
		});
		stride += width / JOINTS_PER_WORD;

		if (influences !== SkinLayout.Single) {
			attributes.push({
				shaderLocation: MeshAttribute.Weights,
				offset: stride * FLOAT32_BYTES,
				format: 'float32x' + width,
				width
			});
			stride += width;
		}
	}

	const layout = {
		influences,
		buffer: { arrayStride: stride * FLOAT32_BYTES, attributes },
		lanes
	};
	vertexLayouts.set(key, layout);
	return layout;
};

/** Supplies both backends with the same variants, packed layout, and geometry upload cost. */
export const meshPreparation = (primitive: PreparedPrimitive) => {
	const layout = skinLayout(primitive);
	const base = meshShader(primitive, false, InstanceWinding.Normal, layout);
	const shaders = [
		base,
		meshShader(primitive, true, InstanceWinding.Normal, layout),
		meshShader(primitive, false, InstanceWinding.Mixed, layout),
		meshShader(primitive, true, InstanceWinding.Mixed, layout),
		meshShader(primitive, false, InstanceWinding.Mirrored, layout),
		meshShader(primitive, true, InstanceWinding.Mirrored, layout),
		base.animated ? base : { ...base, key: base.key | (1 << 18), translationOnly: true }
	];
	const vertices = vertexLayout(base.attributes, layout);
	const { geometry } = primitive;
	const alignment = Uint32Array.BYTES_PER_ELEMENT;
	const indexBytes = Math.ceil((geometry.indices?.data.byteLength ?? 0) / alignment) * alignment;

	return {
		shaders,
		vertices,
		bytes: geometry.vertexCount * vertices.buffer.arrayStride + indexBytes
	};
};

/** Packs immutable mesh data once and keeps full precision for attributes the shader reads. */
export const packVertices = (
	model: ModelAsset,
	primitive: ModelPrimitive,
	layout: VertexLayout
): Uint8Array<ArrayBuffer> => {
	const bytes = modelBytes(model, primitive.vertices);
	const { lanes } = layout;

	if (!layout.influences && lanes.length === VERTEX_FLOATS) {
		return bytes;
	}

	const aligned = bytes.byteOffset % FLOAT32_BYTES === 0 ? bytes : bytes.slice();
	const source = new Float32Array(
		aligned.buffer,
		aligned.byteOffset,
		aligned.byteLength / FLOAT32_BYTES
	);
	const stride = layout.buffer.arrayStride / FLOAT32_BYTES;
	const packed = new Float32Array(primitive.vertexCount * stride);
	const indices = layout.influences ? new Uint16Array(packed.buffer) : undefined;
	const jointWords = layout.influences === SkinLayout.Full ? INFLUENCES / JOINTS_PER_WORD : 1;
	const { joints, weights, vertexCount } = primitive;
	const laneCount = lanes.length;

	for (let vertex = 0; vertex < vertexCount; vertex++) {
		const from = vertex * VERTEX_FLOATS;
		const to = vertex * stride;

		for (let lane = 0; lane < laneCount; lane++) {
			packed[to + lane] = source[from + lanes[lane]];
		}

		// Preserve the order of the positive weights. The first joint is
		// always active and any unused trailing lanes remain zero-filled.
		if (indices && joints && weights) {
			const start = vertex * INFLUENCES;
			const offset = to + laneCount;
			const first = offset * JOINTS_PER_WORD;
			const total =
				weights[start] + weights[start + 1] + weights[start + 2] + weights[start + 3];
			let slot = 0;

			for (let i = 0; i < INFLUENCES; i++) {
				const weight = weights[start + i];
				if (weight === 0) {
					continue;
				}

				indices[first + slot] = joints[start + i];
				if (layout.influences === SkinLayout.Single) {
					break;
				}

				packed[offset + jointWords + slot] = weight / total;
				slot++;
			}
		}
	}

	return new Uint8Array(packed.buffer);
};
