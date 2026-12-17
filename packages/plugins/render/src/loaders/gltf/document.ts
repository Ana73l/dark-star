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
		type: string;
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
		channels: { sampler: number; target: { node?: number; path: string } }[];
		samplers: { input: number; output: number; interpolation?: string }[];
	}[];
}

export interface GltfTextureInfo {
	index: number;
	texCoord?: number;
}
