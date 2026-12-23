/** Axis-aligned bounds in model or primitive space. */
export interface Bounds3 {
	readonly min: readonly [number, number, number];
	readonly max: readonly [number, number, number];
}

/** Contiguous bytes in one of a model's binary buffers. */
export interface BufferSpan {
	readonly buffer: number;
	readonly byteOffset: number;
	readonly byteLength: number;
}

/** Integer width of a triangle index buffer. */
export const IndexFormat = {
	Uint16: 0,
	Uint32: 1
} as const;
export type IndexFormat = (typeof IndexFormat)[keyof typeof IndexFormat];

/** Determines how a material combines its alpha with the framebuffer. */
export const AlphaMode = {
	Opaque: 0,
	Mask: 1,
	Blend: 2
} as const;
export type AlphaMode = (typeof AlphaMode)[keyof typeof AlphaMode];

/** @internal glTF's default threshold for materials with masked alpha. */
export const DEFAULT_ALPHA_CUTOFF = 0.5;

/** @internal glTF and WebGL numeric values for texture wrap modes. */
export const TextureWrap = {
	Repeat: 10497,
	ClampToEdge: 33071,
	MirroredRepeat: 33648
} as const;

/** @internal glTF and WebGL numeric values for the filters used by the renderer. */
export const TextureFilter = {
	Nearest: 9728,
	Linear: 9729,
	NearestMipmapNearest: 9984,
	LinearMipmapNearest: 9985,
	NearestMipmapLinear: 9986,
	LinearMipmapLinear: 9987
} as const;

/** Block formats used by the DDS glTF extension. */
export const BlockFormat = { BC1: 0, BC2: 1, BC3: 2 } as const;
export type BlockFormat = (typeof BlockFormat)[keyof typeof BlockFormat];

/** Native GPU blocks arranged in descending mip levels. */
export interface BlockImage {
	readonly format: BlockFormat;
	readonly width: number;
	readonly height: number;
	readonly levels: readonly Uint8Array<ArrayBuffer>[];
}

export type TextureImage = ImageBitmap | BlockImage;

/** Decoded image or native GPU blocks and sampler parameters. */
export interface TextureAsset {
	readonly image: TextureImage;
	readonly wrapS: number;
	readonly wrapT: number;
	readonly minFilter: number;
	readonly magFilter: number;
}

/** References a model-local texture and the geometry UV set used to sample it. */
export interface TextureBinding {
	readonly texture: number;
	readonly texCoord: number;
}

/** Constants and texture slots of an imported metallic-roughness material. */
export interface MaterialAsset {
	readonly baseColor: readonly [number, number, number, number];
	readonly emissive: readonly [number, number, number];
	readonly metallic: number;
	readonly roughness: number;
	readonly alphaMode: AlphaMode;
	readonly alphaCutoff: number;
	readonly doubleSided: boolean;
	readonly unlit: boolean;
	readonly baseColorTexture?: TextureBinding;
	readonly metallicRoughnessTexture?: TextureBinding;
	readonly normalTexture?: TextureBinding;
	readonly normalScale: number;
	readonly occlusionTexture?: TextureBinding;
	readonly occlusionStrength: number;
	readonly emissiveTexture?: TextureBinding;
}

/** Triangle geometry and its default material slot. */
export interface ModelPrimitive {
	readonly vertices: BufferSpan;
	readonly vertexCount: number;
	/** Whether the source supplies colors. Manually assembled primitives default to true. */
	readonly hasVertexColors?: boolean;
	readonly indices?: {
		readonly data: BufferSpan;
		readonly format: IndexFormat;
		readonly count: number;
	};
	readonly materialSlot: number;
	readonly bounds: Bounds3;
	readonly joints?: Uint16Array;
	readonly weights?: Float32Array;
	readonly morphTargets: readonly MorphTarget[];
}

/** Per-vertex offsets to apply to the base geometry at a given weight. */
export interface MorphTarget {
	readonly position?: Float32Array;
	readonly normal?: Float32Array;
	readonly tangent?: Float32Array;
}

/** Reusable triangle primitives and optional default morph weights. */
export interface ModelMesh {
	readonly primitives: readonly ModelPrimitive[];
	readonly morphWeights?: Float32Array;
}

/** One object in a model hierarchy. Referenced indices are local to the model. */
export interface ModelNode {
	readonly children: readonly number[];
	/** Column-major local affine transform in glTF coordinates. */
	readonly localTransform: Float32Array<ArrayBuffer>;
	readonly mesh?: number;
	readonly skin?: number;
	readonly morphWeights?: Float32Array;
}

/** Joint node indices and their column-major inverse bind matrices. */
export interface SkinAsset {
	readonly joints: Uint32Array;
	readonly inverseBindMatrices: Float32Array;
}

/** The node property driven by an animation track. */
export const AnimationChannel = {
	Translation: 0,
	Rotation: 1,
	Scale: 2,
	Weights: 3
} as const;
export type AnimationChannel = (typeof AnimationChannel)[keyof typeof AnimationChannel];

/** Method for evaluating an animation track between keyframes. */
export const Interpolation = {
	Step: 0,
	Linear: 1,
	CubicSpline: 2
} as const;
export type Interpolation = (typeof Interpolation)[keyof typeof Interpolation];

/** Keyframe times and values for one node property. */
export interface AnimationTrack {
	readonly node: number;
	readonly channel: AnimationChannel;
	readonly interpolation: Interpolation;
	/** Keyframe times in seconds. */
	readonly times: Float32Array;
	/** Cubic-spline rows contain the incoming tangent, value, and outgoing tangent. */
	readonly values: Float32Array;
}

/** Named imported animation with a duration in seconds and model-local tracks. */
export interface AnimationClip {
	readonly name: string;
	readonly duration: number;
	readonly tracks: readonly AnimationTrack[];
}

/**
 * Decoded data for one asset ID. Nodes, mesh indices, and material slots
 * are local to the model. The same data lives behind every instance of it.
 */
export interface ModelAsset {
	readonly buffers: readonly Uint8Array<ArrayBuffer>[];
	readonly roots: readonly number[];
	readonly nodes: readonly ModelNode[];
	readonly meshes: readonly ModelMesh[];
	readonly materials: readonly MaterialAsset[];
	/** Maps each primitive's material slot to a material index. */
	readonly materialSlots: Uint32Array;
	readonly textures: readonly TextureAsset[];
	readonly skins: readonly SkinAsset[];
	readonly clips: readonly AnimationClip[];
	readonly bounds: Bounds3;
}

/** @internal Position, normal, two UV pairs, and linear RGBA vertex color. */
export const VERTEX_FLOATS = 14;

/** @internal Creates a byte view over an asset buffer span. */
export const modelBytes = (model: ModelAsset, span: BufferSpan): Uint8Array<ArrayBuffer> =>
	model.buffers[span.buffer].subarray(span.byteOffset, span.byteOffset + span.byteLength);
