import { assert } from '@dark-star/ecs';

import { identity, normalTransform, type Matrix } from '../matrix';
import {
	AlphaMode,
	type MaterialAsset,
	type ModelAsset,
	type ModelPrimitive,
	type TextureAsset
} from '../model';
import { visitPrimitives } from '../model-traversal';

/** @internal Byte width of a vertex or uniform float. */
export const FLOAT32_BYTES = Float32Array.BYTES_PER_ELEMENT;

/** @internal Background color in linear RGBA. */
export const FRAME_CLEAR_COLOR = { r: 0.035, g: 0.05, b: 0.075, a: 1 } as const;

/** @internal Material texture slots sampled in sRGB. */
export const ColorTextureSlot = { BaseColor: 0, Emissive: 4 } as const;

/** @internal Float offsets into the view uniform block. */
export const ViewUniformOffset = {
	Eye: 16,
	LightDirection: 20,
	LightRadiance: 24
} as const;

/** Float offsets into the draw uniform block. */
const DrawUniformOffset = {
	Node: 0,
	NodeNormal: 16,
	BaseColor: 32,
	Surface: 36,
	Emissive: 40,
	Winding: 43,
	TexCoords: 44,
	AlphaMode: 49,
	AlphaCutoff: 50,
	DoubleSided: 51,
	Unlit: 52,
	TextureMask: 53
} as const;

/** @internal Root position is streamed independently of rotation, scale, and tint. */
export const INSTANCE_POSITION_FLOATS = 3;
export const INSTANCE_ATTRIBUTE_FLOATS = 11;

/** @internal View-projection matrix, eye, and directional light. */
export const VIEW_FLOATS = 28;

/** @internal Node transform, normal transform, and material fields. */
export const DRAW_FLOATS = 56;

export interface PreparedPrimitive {
	readonly geometry: ModelPrimitive;
	readonly uniforms: Float32Array<ArrayBuffer>;
	readonly textures: readonly (TextureAsset | undefined)[];
	readonly textureMask: number;
	readonly secondaryUvMask: number;
	readonly material: MaterialAsset;
	readonly winding: number;
	readonly blend: boolean;
}

export interface ModelBatch {
	readonly model: ModelAsset;
	readonly primitives: readonly PreparedPrimitive[];
	readonly radius: number;
	readonly positions: InstanceStream;
	readonly attributes: InstanceStream;
	count: number;
	/** Visible instances with an explicit tint or scale. */
	tintedCount: number;
	scaledCount: number;
}

/** A packed GPU stream and the coalesced range changed since its last upload. */
export interface InstanceStream {
	data: Float32Array<ArrayBuffer>;
	start: number;
	end: number;
}

export interface TransparentDraw {
	batch: ModelBatch;
	primitive: number;
	row: number;
	distance: number;
}

export interface Frame {
	readonly view: Float32Array<ArrayBuffer>;
	readonly viewRevision: number;
	readonly batches: readonly ModelBatch[];
	readonly transparent: readonly TransparentDraw[];
	readonly width: number;
	readonly height: number;
}

export interface GraphicsBackend extends Disposable {
	prepare?(model: ModelAsset): Promise<void>;
	draw(frame: Frame): void;
	release(batch: ModelBatch): void;
}

const preparePrimitive = (
	model: ModelAsset,
	geometry: ModelPrimitive,
	transform: Matrix
): PreparedPrimitive => {
	const material = model.materials[model.materialSlots[geometry.materialSlot]];
	assert(material, 'Missing model material slot');

	const uniforms = new Float32Array(DRAW_FLOATS);
	const normals = identity();
	const winding = normalTransform(normals, transform);
	uniforms.set(transform, DrawUniformOffset.Node);
	uniforms.set(normals, DrawUniformOffset.NodeNormal);
	uniforms.set(material.baseColor, DrawUniformOffset.BaseColor);
	uniforms.set(
		[material.metallic, material.roughness, material.normalScale, material.occlusionStrength],
		DrawUniformOffset.Surface
	);
	uniforms.set(material.emissive, DrawUniformOffset.Emissive);
	uniforms[DrawUniformOffset.Winding] = winding;

	const bindings = [
		material.baseColorTexture,
		material.metallicRoughnessTexture,
		material.normalTexture,
		material.occlusionTexture,
		material.emissiveTexture
	];
	let secondaryUvMask = 0;
	const textures = bindings.map((binding, slot) => {
		if (binding === undefined) {
			return undefined;
		}

		const texture = model.textures[binding.texture];
		assert(texture, 'Missing model material texture');
		uniforms[DrawUniformOffset.TexCoords + slot] = binding.texCoord;
		uniforms[DrawUniformOffset.TextureMask] += 1 << slot;
		secondaryUvMask |= Number(binding.texCoord === 1) << slot;

		return texture;
	});

	uniforms[DrawUniformOffset.AlphaMode] = material.alphaMode;
	uniforms[DrawUniformOffset.AlphaCutoff] = material.alphaCutoff;
	uniforms[DrawUniformOffset.DoubleSided] = material.doubleSided ? 1 : 0;
	uniforms[DrawUniformOffset.Unlit] = material.unlit ? 1 : 0;

	return {
		geometry,
		uniforms,
		textures,
		textureMask: uniforms[DrawUniformOffset.TextureMask],
		secondaryUvMask,
		material,
		winding,
		blend: material.alphaMode === AlphaMode.Blend
	};
};

type PreparedModel = Pick<ModelBatch, 'primitives' | 'radius'>;
const preparedModels = new WeakMap<ModelAsset, PreparedModel>();

/** @internal Shares immutable draw data between pipeline preparation and instance batches. */
export const prepareModel = (model: ModelAsset): PreparedModel => {
	const cached = preparedModels.get(model);

	if (cached) {
		return cached;
	}

	const primitives: PreparedPrimitive[] = [];
	visitPrimitives(model, (primitive, transform) => {
		primitives.push(preparePrimitive(model, primitive, transform));
	});

	const { min, max } = model.bounds;
	const radius = Math.hypot(
		Math.max(Math.abs(min[0]), Math.abs(max[0])),
		Math.max(Math.abs(min[1]), Math.abs(max[1])),
		Math.max(Math.abs(min[2]), Math.abs(max[2]))
	);

	const prepared = { primitives, radius };
	preparedModels.set(model, prepared);
	return prepared;
};

/** @internal Creates the instance streams for a loaded model. */
export const createBatch = (model: ModelAsset): ModelBatch => {
	return {
		model,
		...prepareModel(model),
		positions: { data: new Float32Array(INSTANCE_POSITION_FLOATS), start: Infinity, end: 0 },
		attributes: { data: new Float32Array(INSTANCE_ATTRIBUTE_FLOATS), start: Infinity, end: 0 },
		count: 0,
		tintedCount: 0,
		scaledCount: 0
	};
};

/** @internal Coalesces updates to a single float range per stream. */
export const markInstanceRange = (stream: InstanceStream, start: number, end: number): void => {
	if (start < stream.start) {
		stream.start = start;
	}

	if (end > stream.end) {
		stream.end = end;
	}
};
