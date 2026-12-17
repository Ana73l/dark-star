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
	Color: 4
} as const;

export const MaterialTexture = {
	BaseColor: 0,
	MetallicRoughness: 1,
	Normal: 2,
	Occlusion: 3,
	Emissive: 4
} as const;

export interface MeshShader {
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

/** The key captures pipeline state and shader code, leaving material values in uniforms. */
export const meshShader = (
	primitive: PreparedPrimitive,
	tinted: boolean,
	winding: InstanceWinding
): MeshShader => {
	const { unlit, doubleSided, alphaMode: alpha } = primitive.material;
	const textures = unlit
		? primitive.textureMask & (1 << MaterialTexture.BaseColor)
		: primitive.textureMask;
	const secondaryUvs = primitive.secondaryUvMask & textures;
	const color = primitive.geometry.hasVertexColors !== false;
	const needsFrontFace = !unlit || !doubleSided;
	const varyingWinding = needsFrontFace && winding === InstanceWinding.Mixed;
	const flipFrontFace =
		needsFrontFace &&
		!varyingWinding &&
		primitive.winding < 0 !== (winding === InstanceWinding.Mirrored);
	const attributes =
		(1 << MeshAttribute.Position) |
		(Number(!unlit) << MeshAttribute.Normal) |
		(Number(textures !== secondaryUvs) << MeshAttribute.Uv0) |
		(Number(secondaryUvs !== 0) << MeshAttribute.Uv1) |
		(Number(color) << MeshAttribute.Color);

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
		(Number(primitive.identityNode) << 20);

	return {
		key,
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

export const vertexLayout = (mask: number): VertexLayout => {
	const cached = vertexLayouts.get(mask);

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

	const layout = {
		buffer: { arrayStride: lanes.length * FLOAT32_BYTES, attributes },
		lanes
	};
	vertexLayouts.set(mask, layout);
	return layout;
};

/** Supplies both backends with the same variants, packed layout, and geometry upload cost. */
export const meshPreparation = (primitive: PreparedPrimitive) => {
	const base = meshShader(primitive, false, InstanceWinding.Normal);
	const shaders = [
		base,
		meshShader(primitive, true, InstanceWinding.Normal),
		meshShader(primitive, false, InstanceWinding.Mixed),
		meshShader(primitive, true, InstanceWinding.Mixed),
		meshShader(primitive, false, InstanceWinding.Mirrored),
		meshShader(primitive, true, InstanceWinding.Mirrored),
		{ ...base, key: base.key | (1 << 18), translationOnly: true }
	];
	const vertices = vertexLayout(base.attributes);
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

	if (lanes.length === VERTEX_FLOATS) {
		return bytes;
	}

	const aligned = bytes.byteOffset % FLOAT32_BYTES === 0 ? bytes : bytes.slice();
	const source = new Float32Array(
		aligned.buffer,
		aligned.byteOffset,
		aligned.byteLength / FLOAT32_BYTES
	);
	const packed = new Float32Array(primitive.vertexCount * lanes.length);

	for (let vertex = 0; vertex < primitive.vertexCount; vertex++) {
		const from = vertex * VERTEX_FLOATS;
		const to = vertex * lanes.length;

		for (let lane = 0; lane < lanes.length; lane++) {
			packed[to + lane] = source[from + lanes[lane]];
		}
	}

	return new Uint8Array(packed.buffer);
};
