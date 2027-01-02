import { assert } from '@dark-star/ecs';
import type { Color3 } from '@dark-star/graphics';

import { modelAnimations } from '../animation/baked-bones';
import type { SkyImage } from '../loaders/sky';
import { identity, normalTransform, type Matrix } from '../matrix';
import {
	AlphaMode,
	TextureFilter,
	type Bounds3,
	type MaterialAsset,
	type ModelAsset,
	type ModelPrimitive,
	type TextureAsset,
	type TextureImage
} from '../model';
import { visitPrimitives } from '../model-traversal';
import type { ParticleRuntime } from '../particles/runtime';
import type { SpriteBatches } from '../scene/sprite-batches';
import type { ViewSky } from '../scene/view-sky';
import type { DirectionalShadows } from '../shadows/directional-shadows';
import { instanceLayouts, type InstanceLayout } from './instance-layout';

/** @internal Byte width of a vertex or uniform float. */
export const FLOAT32_BYTES = Float32Array.BYTES_PER_ELEMENT;

/** @internal Background color in linear RGBA. */
export const FRAME_CLEAR_COLOR = { r: 0.035, g: 0.05, b: 0.075, a: 1 } as const;

/** @internal Resolve the opaque clear color once at device creation. */
export const frameClearColor = (color?: Color3) => {
	if (!color) {
		return FRAME_CLEAR_COLOR;
	}

	const [r, g, b] = color;
	assert([r, g, b].every((v) => Number.isFinite(v) && v >= 0 && v <= 1), 'Expected linear RGB channels in [0, 1]');

	return { r, g, b, a: 1 };
};

/** @internal Material texture slots sampled in sRGB. */
export const ColorTextureSlot = { BaseColor: 0, Emissive: 4 } as const;
const MAX_ALPHA_BYTE = 255;

/** @internal The first texture alpha byte that passes the material's fixed mask test. */
export interface PreparedTexture extends TextureAsset {
	readonly maskCutoff?: number;
}

/** @internal Shared limits for the std140 and WGSL view blocks. */
export const MAX_FOG_LAYERS = 8;
export const MAX_FOG_VOLUMES = 16;
export const FOG_LAYER_FLOATS = 12;
export const FOG_VOLUME_FLOATS = 16;
export const MAX_DIRECTIONAL_LIGHTS = 8;
export const MAX_LOCAL_LIGHTS = 64;
export const DIRECTIONAL_LIGHT_FLOATS = 8;
export const LOCAL_LIGHT_FLOATS = 12;

const FOG_VOLUMES = 44 + MAX_FOG_LAYERS * FOG_LAYER_FLOATS;
const EXTRA_DIRECTIONS = FOG_VOLUMES + MAX_FOG_VOLUMES * FOG_VOLUME_FLOATS;

/**
 * @internal Float offsets into the view uniform block.
 *
 * Every field after the matrix is a vec4. Eye.w selects parallel rays and Ray.w
 * selects the up axis. The three ambient alpha slots hold the gradient flag,
 * atmospheric layer count and local volume count, respectively. The primary
 * direction and radiance carry the total directional and local counts in w.
 * Additional lights follow the fog arrays so a scene with one sun still
 * uploads only the camera and its active environment.
 */
export const ViewUniformOffset = {
	Eye: 16,
	LightDirection: 20,
	LightRadiance: 24,
	Ray: 28,
	AmbientSky: 32,
	AmbientGround: 36,
	AmbientHorizon: 40,
	FogLayers: 44,
	FogVolumes: FOG_VOLUMES,
	ExtraDirections: EXTRA_DIRECTIONS,
	LocalLights: EXTRA_DIRECTIONS + (MAX_DIRECTIONAL_LIGHTS - 1) * DIRECTIONAL_LIGHT_FLOATS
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
	TextureMask: 53,
	PaletteOffset: 54,
	BoneRowShift: 55
} as const;

/** @internal Root position is streamed independently of rotation, scale, and tint. */
export const INSTANCE_POSITION_FLOATS = 3;
export const TRANSLATION_VARIANT = 6;

/** Winding of the visible instance transforms, independent of the model node transform. */
export const InstanceWinding = { Normal: 0, Mixed: 1, Mirrored: 2 } as const;
export type InstanceWinding = (typeof InstanceWinding)[keyof typeof InstanceWinding];

/** @internal Maximum capacity. Cameras upload only the active prefix of this block. */
export const VIEW_FLOATS = ViewUniformOffset.LocalLights + MAX_LOCAL_LIGHTS * LOCAL_LIGHT_FLOATS;

/** @internal Node transform, normal transform, and material fields. */
export const DRAW_FLOATS = 56;

export interface PreparedPrimitive {
	/** A rigid node reads one transform, a skinned primitive blends its weighted joints. */
	readonly animated?: boolean;
	readonly skinned?: boolean;
	readonly geometry: ModelPrimitive;
	readonly uniforms: Float32Array<ArrayBuffer>;
	readonly textures: readonly (PreparedTexture | undefined)[];
	readonly textureMask: number;
	readonly secondaryUvMask: number;
	readonly material: MaterialAsset;
	readonly identityNode: boolean;
	readonly winding: number;
	readonly blend: boolean;
}

interface TransparentPrimitive {
	readonly primitive: number;
	readonly x: number;
	readonly y: number;
	readonly z: number;
}

export interface ModelBatch {
	/** Shared by all instances of this model, including its stationary prefix. */
	layout: InstanceLayout;
	readonly model: ModelAsset;
	readonly primitives: readonly PreparedPrimitive[];
	/** Model-space centers of the primitives that need back-to-front ordering. */
	readonly transparentPrimitives?: readonly TransparentPrimitive[];
	/** Model-space envelope of the mesh, including its baked animation poses. */
	readonly bounds: Bounds3;
	readonly radius: number;
	readonly positions: InstanceStream;
	readonly attributes: InstanceStream;
	/** Index into the active scene batches while this model has visible instances. */
	activeIndex: number;
	count: number;
	/** Instances requiring tint in this pass. Only non-unit alpha affects shadow depth. */
	tintedCount: number;
	/** Visible instances whose scale reverses triangle winding. */
	mirroredCount: number;
	/** Instances requiring rotation, scale, or tint in this pass. */
	attributeCount: number;
}

/** Selects a precompiled shader for the current batch contents. */
export const instanceVariant = (batch: ModelBatch): number => {
	if (batch.attributeCount === 0 && batch.layout.receiver < 0 && batch.layout.animation < 0) {
		return TRANSLATION_VARIANT;
	}

	const winding =
		batch.mirroredCount === 0
			? InstanceWinding.Normal
			: batch.mirroredCount === batch.count
				? InstanceWinding.Mirrored
				: InstanceWinding.Mixed;

	return (winding << 1) | Number(batch.tintedCount > 0);
};

/** A packed GPU stream and the coalesced range changed since its last upload. */
export interface InstanceStream {
	data: Float32Array;
	start: number;
	end: number;
}

export interface TransparentDraw {
	batch: ModelBatch;
	primitive: number;
	row: number;
	count: number;
	distance: number;
}

export interface Frame {
	readonly particles?: ParticleRuntime;
	readonly sprites?: SpriteBatches;
	readonly width: number;
	readonly height: number;
	readonly fullscreen: boolean;
	readonly views: readonly ViewFrame[];
}

export interface ViewFrame {
	/** Camera projection before multiplying by the view matrix. Soft particles invert its depth terms. */
	readonly projection?: Float32Array;
	readonly particleCamera?: Float32Array;
	readonly layers?: number;
	readonly planes?: Float32Array;
	readonly sky?: ViewSky;
	readonly shadows?: DirectionalShadows;
	readonly view: Float32Array<ArrayBuffer>;
	readonly viewFloats: number;
	readonly viewRevision: number;
	readonly dirtyBatches: readonly ModelBatch[];
	/** Changes when batch membership, counts, or instance formats can change. */
	readonly batchRevision: number;
	/** Estimated instance count in the camera's pages, including pending models. */
	readonly instanceCapacityHint: number;
	readonly batches: readonly ModelBatch[];
	/** Optional order for opaque batches. Instance uploads still use activeIndex. */
	readonly opaqueOrder?: OpaqueOrder;
	readonly transparent: readonly TransparentDraw[];
	/** Viewport bounds in framebuffer pixels, measured from the top left. */
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
	/** Clears the viewport before drawing when it overlaps an earlier view. */
	readonly clearRegion: boolean;
}

export interface OpaqueOrder {
	readonly batches: readonly ModelBatch[];
	readonly buckets: Uint8Array;
	readonly revision: number;
}

export interface GraphicsBackend extends Disposable {
	readonly gpuMilliseconds?: number;
	readonly shadowGpuMilliseconds?: number;
	readonly maxShadowMapSize?: number;
	/** Backends can defer a layout switch until a compatible pipeline is drawable. */
	readonly layoutRevision?: number;
	instanceLayout?(model: ModelAsset, preferred: InstanceLayout): InstanceLayout;
	readonly needsInstanceCapacityHint?: boolean;
	readonly supportsBlockTextures?: boolean;
	prepare(model: ModelAsset): ModelUpload;
	/** Opens validation for a synchronous slice of GPU upload work. */
	beginUploadScope?(): () => Promise<void>;
	/** Submits GPU work collected within the current streaming budget. */
	flushUploads?(): void;
	/** Publishes resources that are safe to share with other models. */
	publishUpload?(model: ModelAsset): void;
	/** Returns whether the backend consumed the frame's instance uploads. */
	draw(frame: Frame): boolean;
	releaseView(view: ViewFrame): void;
	releaseSpriteTexture?(texture: TextureAsset): void;
	releaseSky?(sky: SkyImage): void;
	release(model: ModelAsset): void;
}

/** Yields the byte cost before an upload or a promise while GPU work is pending. */
export type ModelUpload = Generator<number | Promise<unknown>, void>;

/** Checks image dimensions before a backend allocates GPU storage. */
export const validateTextureSize = (texture: TextureAsset, limit: number): void => {
	const { width, height } = texture.image;
	assert(
		width <= limit && height <= limit,
		`Texture ${width} × ${height} exceeds the device limit of ${limit} pixels per side`
	);
};

/** Uses the authored filter to decide whether to prepare a mip chain. */
export const mipCount = ({ image, minFilter }: TextureAsset): number => {
	if (
		minFilter < TextureFilter.NearestMipmapNearest ||
		minFilter > TextureFilter.LinearMipmapLinear
	) {
		return 1;
	}

	return imageMipCount(image);
};

/** Number of levels available when an image is sampled with mipmaps. */
export const imageMipCount = (image: TextureImage): number =>
	'levels' in image
		? image.levels.length
		: 1 + Math.floor(Math.log2(Math.max(image.width, image.height)));

/**
 * @internal
 *
 * A mask compares texture alpha multiplied by the material's base alpha.
 * Only the diffuse bitmap needs coverage correction. Keep authored block
 * levels intact and leave vertex colors and instance tints to the shader.
 */
export const maskedTexture = (texture: TextureAsset, material: MaterialAsset): PreparedTexture => {
	if (
		material.alphaMode !== AlphaMode.Mask ||
		'levels' in texture.image ||
		mipCount(texture) === 1
	) {
		return texture;
	}

	const maskCutoff = Math.ceil((material.alphaCutoff / material.baseColor[3]) * MAX_ALPHA_BYTE);

	return maskCutoff > 0 && maskCutoff <= MAX_ALPHA_BYTE ? { ...texture, maskCutoff } : texture;
};

/** Amount of texture data prepared within the streaming budget. */
export const textureBytes = (source: TextureAsset): number => {
	const { image } = source;
	const levels = mipCount(source);
	let bytes = 0;

	for (let level = 0; level < levels; level++) {
		bytes +=
			'levels' in image
				? image.levels[level].byteLength
				: Math.max(1, Math.floor(image.width / 2 ** level)) *
					Math.max(1, Math.floor(image.height / 2 ** level)) *
					4;
	}

	return bytes;
};

const preparePrimitive = (
	model: ModelAsset,
	geometry: ModelPrimitive,
	transform: Matrix,
	node: number
): PreparedPrimitive => {
	const material = model.materials[model.materialSlots[geometry.materialSlot]];
	assert(material, 'Missing model material slot');

	const uniforms = new Float32Array(DRAW_FLOATS);
	const animation = modelAnimations.get(model);
	const skinned = !!animation && model.nodes[node].skin !== undefined;

	if (animation) {
		uniforms[DrawUniformOffset.PaletteOffset] = animation.nodeOffsets[node];
		uniforms[DrawUniformOffset.BoneRowShift] = animation.rowShift;
	}

	const normals = identity();
	const identityNode = normals.every((value, index) => transform[index] === value);
	const winding = identityNode || skinned ? 1 : normalTransform(normals, transform);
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

		return slot === ColorTextureSlot.BaseColor ? maskedTexture(texture, material) : texture;
	});

	uniforms[DrawUniformOffset.AlphaMode] = material.alphaMode;
	uniforms[DrawUniformOffset.AlphaCutoff] = material.alphaCutoff;
	uniforms[DrawUniformOffset.DoubleSided] = material.doubleSided ? 1 : 0;
	uniforms[DrawUniformOffset.Unlit] = material.unlit ? 1 : 0;

	return {
		animated: !!animation,
		skinned,
		geometry,
		uniforms,
		textures,
		textureMask: uniforms[DrawUniformOffset.TextureMask],
		secondaryUvMask,
		material,
		identityNode,
		winding,
		blend: material.alphaMode === AlphaMode.Blend
	};
};

type PreparedModel = Pick<ModelBatch, 'primitives' | 'transparentPrimitives' | 'bounds' | 'radius'>;
const preparedModels = new WeakMap<ModelAsset, PreparedModel>();

/** @internal Shares immutable draw data between pipeline preparation and instance batches. */
export const prepareModel = (model: ModelAsset): PreparedModel => {
	const cached = preparedModels.get(model);

	if (cached) {
		return cached;
	}

	const primitives: PreparedPrimitive[] = [];
	let transparentPrimitives: TransparentPrimitive[] | undefined;
	visitPrimitives(model, (primitive, transform, node) => {
		const prepared = preparePrimitive(model, primitive, transform, node);

		if (prepared.blend) {
			const { min, max } = primitive.bounds;
			const x = (min[0] + max[0]) * 0.5;
			const y = (min[1] + max[1]) * 0.5;
			const z = (min[2] + max[2]) * 0.5;
			(transparentPrimitives ??= []).push({
				primitive: primitives.length,
				x: transform[0] * x + transform[4] * y + transform[8] * z + transform[12],
				y: transform[1] * x + transform[5] * y + transform[9] * z + transform[13],
				z: transform[2] * x + transform[6] * y + transform[10] * z + transform[14]
			});
		}

		primitives.push(prepared);
	});

	const bounds = modelAnimations.get(model)?.bounds ?? model.bounds;
	const { min, max } = bounds;
	const radius = Math.hypot(
		Math.max(Math.abs(min[0]), Math.abs(max[0])),
		Math.max(Math.abs(min[1]), Math.abs(max[1])),
		Math.max(Math.abs(min[2]), Math.abs(max[2]))
	);

	const prepared = { primitives, transparentPrimitives, bounds, radius };
	preparedModels.set(model, prepared);
	return prepared;
};

/** @internal Creates the instance streams for a loaded model. */
export const createBatch = (model: ModelAsset): ModelBatch => {
	return {
		model,
		...prepareModel(model),
		layout: instanceLayouts[0],
		positions: { data: new Float32Array(INSTANCE_POSITION_FLOATS), start: Infinity, end: 0 },
		attributes: { data: new Float32Array(0), start: Infinity, end: 0 },
		activeIndex: -1,
		count: 0,
		tintedCount: 0,
		mirroredCount: 0,
		attributeCount: 0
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
