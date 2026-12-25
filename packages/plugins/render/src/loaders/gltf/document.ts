import { AnimationChannel, Interpolation } from '../../model';

/** @internal Scalar component count of each supported glTF accessor shape. */
export const GltfAccessorWidth = {
	SCALAR: 1,
	VEC2: 2,
	VEC3: 3,
	VEC4: 4,
	MAT4: 16
} as const;
export type GltfAccessorWidth = (typeof GltfAccessorWidth)[keyof typeof GltfAccessorWidth];

/** @internal Decode glTF target paths into the renderer's numeric channel IDs. */
export const GltfAnimationPath = {
	translation: AnimationChannel.Translation,
	rotation: AnimationChannel.Rotation,
	scale: AnimationChannel.Scale,
	weights: AnimationChannel.Weights
} as const;

/** @internal Decode sampler names once when importing the document. */
export const GltfInterpolation = {
	STEP: Interpolation.Step,
	LINEAR: Interpolation.Linear,
	CUBICSPLINE: Interpolation.CubicSpline
} as const;

export interface GltfDocument {
	asset: { version: string };
	extensionsRequired?: string[];
	scene?: number;
	scenes?: { nodes?: number[] }[];
	nodes?: {
		children?: number[];
		matrix?: number[];
		translation?: number[];
		rotation?: number[];
		scale?: number[];
		mesh?: number;
		skin?: number;
		weights?: number[];
	}[];
	buffers?: { uri?: string; byteLength: number }[];
	bufferViews?: {
		buffer: number;
		byteOffset?: number;
		byteLength: number;
		byteStride?: number;
	}[];
	accessors?: {
		bufferView?: number;
		byteOffset?: number;
		componentType: number;
		normalized?: boolean;
		count: number;
		type: keyof typeof GltfAccessorWidth;
		sparse?: {
			count: number;
			indices: { bufferView: number; byteOffset?: number; componentType: number };
			values: { bufferView: number; byteOffset?: number };
		};
	}[];
	meshes?: {
		weights?: number[];
		primitives: {
			attributes: Record<string, number>;
			indices?: number;
			material?: number;
			mode?: number;
			targets?: Record<string, number>[];
		}[];
	}[];
	images?: { uri?: string; bufferView?: number; mimeType?: string }[];
	textures?: {
		source?: number;
		sampler?: number;
		extensions?: { MSFT_texture_dds?: { source: number } };
	}[];
	samplers?: { wrapS?: number; wrapT?: number; minFilter?: number; magFilter?: number }[];
	materials?: {
		pbrMetallicRoughness?: {
			baseColorFactor?: [number, number, number, number];
			metallicFactor?: number;
			roughnessFactor?: number;
			baseColorTexture?: GltfTextureInfo;
			metallicRoughnessTexture?: GltfTextureInfo;
		};
		emissiveFactor?: [number, number, number];
		emissiveTexture?: GltfTextureInfo;
		normalTexture?: GltfTextureInfo & { scale?: number };
		occlusionTexture?: GltfTextureInfo & { strength?: number };
		alphaMode?: string;
		alphaCutoff?: number;
		doubleSided?: boolean;
		extensions?: { KHR_materials_unlit?: object };
	}[];
	skins?: { joints: number[]; inverseBindMatrices?: number }[];
	animations?: {
		name?: string;
		channels: {
			sampler: number;
			target: { node?: number; path: keyof typeof GltfAnimationPath };
		}[];
		samplers: {
			input: number;
			output: number;
			interpolation?: keyof typeof GltfInterpolation;
		}[];
	}[];
}

export interface GltfTextureInfo {
	index: number;
	texCoord?: number;
}
