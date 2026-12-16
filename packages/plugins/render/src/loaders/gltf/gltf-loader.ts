import type { AssetLoader } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

import { compose, identity } from '../../matrix';
import {
	AnimationChannel,
	AlphaMode,
	Interpolation,
	TextureFilter,
	TextureWrap,
	type AnimationClip,
	type MaterialAsset,
	type ModelAsset,
	type TextureBinding
} from '../../model';
import { modelBounds } from '../../model-traversal';
import { Accessors } from './accessors';
import type { GltfDocument, GltfTextureInfo } from './document';
import { readPrimitive } from './geometry';

const GLB_MAGIC = 0x4654_6c67;
const GLB_VERSION = 2;
const GLB_HEADER_BYTES = 12;
const GLB_CHUNK_HEADER_BYTES = 8;

const GlbChunkType = {
	Json: 0x4e4f_534a,
	Binary: 0x004e_4942
} as const;

const fetchFile = async (url: URL): Promise<Response> => {
	const response = await fetch(url);
	assert(response.ok, 'Could not load ' + url.href + ' (' + response.status + ')');

	return response;
};

const readDocument = (
	bytes: ArrayBuffer
): { document: GltfDocument; binary?: Uint8Array<ArrayBuffer> } => {
	const view = new DataView(bytes);
	const decoder = new TextDecoder();

	if (bytes.byteLength < Uint32Array.BYTES_PER_ELEMENT || view.getUint32(0, true) !== GLB_MAGIC) {
		return { document: JSON.parse(decoder.decode(bytes)) as GltfDocument };
	}

	const jsonOffset = GLB_HEADER_BYTES + GLB_CHUNK_HEADER_BYTES;
	assert(
		bytes.byteLength >= jsonOffset && view.getUint32(4, true) === GLB_VERSION,
		'Expected a glTF 2.0 binary'
	);
	assert(view.getUint32(8, true) === bytes.byteLength, 'Invalid GLB length');
	assert(
		view.getUint32(GLB_HEADER_BYTES + Uint32Array.BYTES_PER_ELEMENT, true) ===
			GlbChunkType.Json,
		'GLB must start with a JSON chunk'
	);
	const jsonLength = view.getUint32(GLB_HEADER_BYTES, true);
	assert(jsonOffset + jsonLength <= bytes.byteLength, 'Truncated GLB JSON chunk');
	const document = JSON.parse(
		decoder.decode(new Uint8Array(bytes, jsonOffset, jsonLength))
	) as GltfDocument;

	let binary: Uint8Array<ArrayBuffer> | undefined;

	for (let offset = jsonOffset + jsonLength; offset < bytes.byteLength; ) {
		const payloadOffset = offset + GLB_CHUNK_HEADER_BYTES;
		assert(payloadOffset <= bytes.byteLength, 'Truncated GLB chunk header');
		const length = view.getUint32(offset, true);
		assert(length <= bytes.byteLength - payloadOffset, 'Truncated GLB chunk');

		if (view.getUint32(offset + Uint32Array.BYTES_PER_ELEMENT, true) === GlbChunkType.Binary) {
			assert(binary === undefined, 'Duplicate GLB binary chunk');
			binary = new Uint8Array(bytes, payloadOffset, length);
		}

		offset = payloadOffset + length;
	}

	return { document, binary };
};

const readImages = async (
	document: GltfDocument,
	reader: Accessors,
	url: URL
): Promise<ImageBitmap[]> => {
	const results = await Promise.allSettled(
		(document.images ?? []).map(async (image) => {
			const response =
				image.uri === undefined ? undefined : await fetchFile(new URL(image.uri, url));
			assert(
				response !== undefined || image.bufferView !== undefined,
				'Missing glTF image source'
			);
			const blob =
				response === undefined
					? new Blob([reader.bytes(image.bufferView!)], { type: image.mimeType })
					: await response.blob();

			return createImageBitmap(blob, {
				colorSpaceConversion: 'none',
				premultiplyAlpha: 'none'
			});
		})
	);
	const images: ImageBitmap[] = [];
	const errors: unknown[] = [];

	for (const result of results) {
		if (result.status === 'fulfilled') {
			images.push(result.value);
		} else {
			errors.push(result.reason);
		}
	}

	if (errors.length > 0) {
		for (const image of images) {
			image.close();
		}

		throw new AggregateError(errors, 'Could not decode glTF images');
	}

	return images;
};

const binding = (source?: GltfTextureInfo): TextureBinding | undefined => {
	if (source === undefined) {
		return undefined;
	}

	const texCoord = source.texCoord ?? 0;
	assert(texCoord === 0 || texCoord === 1, 'The renderer supports the first two glTF UV sets');

	return { texture: source.index, texCoord };
};

const material = (source: NonNullable<GltfDocument['materials']>[number] = {}): MaterialAsset => {
	const pbr = source.pbrMetallicRoughness;

	return {
		baseColor: pbr?.baseColorFactor ?? [1, 1, 1, 1],
		emissive: source.emissiveFactor ?? [0, 0, 0],
		metallic: pbr?.metallicFactor ?? 1,
		roughness: pbr?.roughnessFactor ?? 1,
		alphaMode:
			source.alphaMode === 'BLEND'
				? AlphaMode.Blend
				: source.alphaMode === 'MASK'
					? AlphaMode.Mask
					: AlphaMode.Opaque,
		alphaCutoff: source.alphaCutoff ?? 0.5,
		doubleSided: source.doubleSided ?? false,
		unlit: source.extensions?.KHR_materials_unlit !== undefined,
		baseColorTexture: binding(pbr?.baseColorTexture),
		metallicRoughnessTexture: binding(pbr?.metallicRoughnessTexture),
		normalTexture: binding(source.normalTexture),
		normalScale: source.normalTexture?.scale ?? 1,
		occlusionTexture: binding(source.occlusionTexture),
		occlusionStrength: source.occlusionTexture?.strength ?? 1,
		emissiveTexture: binding(source.emissiveTexture)
	};
};

const channels: Readonly<Record<string, AnimationChannel>> = {
	translation: AnimationChannel.Translation,
	rotation: AnimationChannel.Rotation,
	scale: AnimationChannel.Scale,
	weights: AnimationChannel.Weights
};

const animation = (
	source: NonNullable<GltfDocument['animations']>[number],
	reader: Accessors
): AnimationClip => {
	let duration = 0;
	const tracks = source.channels.flatMap(({ sampler, target }) => {
		if (target.node === undefined) {
			return [];
		}

		const channel = channels[target.path];
		assert(
			channel !== undefined && Object.hasOwn(channels, target.path),
			'Unsupported glTF animation channel'
		);
		const config = source.samplers[sampler];
		assert(config, 'Missing glTF animation sampler');
		const times = reader.floats(config.input);
		duration = Math.max(duration, times[times.length - 1]);

		return [
			{
				node: target.node,
				channel,
				interpolation:
					config.interpolation === 'STEP'
						? Interpolation.Step
						: config.interpolation === 'CUBICSPLINE'
							? Interpolation.CubicSpline
							: Interpolation.Linear,
				times,
				values: reader.floats(config.output)
			}
		];
	});

	return { name: source.name ?? '', duration, tracks };
};

/**
 * Loads glTF 2.0 JSON and GLB into the native model format.
 *
 * @remarks
 * Resolves external buffers and images relative to the model URL, packs the
 * vertex data, and decodes each image once for the resulting asset. Use
 * {@link GltfLoader.dispose} to close the images if you use the loader
 * independently of an asset manager.
 */
export class GltfLoader implements AssetLoader<ModelAsset> {
	/**
	 * @param release - Releases the renderer's GPU state for a decoded model.
	 * @param prepare - Warms renderer resources before the decoded model becomes available.
	 */
	public constructor(
		public readonly release?: (model: ModelAsset) => void,
		public readonly prepare?: (model: ModelAsset) => Promise<void> | undefined
	) {}

	/**
	 * Fetches a model and its referenced files, then decodes the scene.
	 *
	 * @param url - Absolute URL of the glTF or GLB model.
	 * @returns The decoded geometry, scene nodes, materials, and animation data.
	 */
	public async load(url: URL): Promise<ModelAsset> {
		const response = await fetchFile(url);
		const { document, binary } = readDocument(await response.arrayBuffer());
		assert(document.asset?.version === '2.0', 'Expected a glTF 2.0 asset');

		for (const extension of document.extensionsRequired ?? []) {
			assert(
				extension === 'KHR_materials_unlit' || extension === 'KHR_mesh_quantization',
				'Unsupported required glTF extension: ' + extension
			);
		}

		const sourceBuffers = await Promise.all(
			(document.buffers ?? []).map(async ({ uri, byteLength }, index) => {
				const bytes =
					uri === undefined
						? index === 0
							? binary
							: undefined
						: new Uint8Array(await (await fetchFile(new URL(uri, url))).arrayBuffer());
				assert(bytes && bytes.byteLength >= byteLength, 'Missing or truncated glTF buffer');

				return bytes.subarray(0, byteLength);
			})
		);

		const reader = new Accessors(document, sourceBuffers);
		const buffers: Uint8Array<ArrayBuffer>[] = [];
		const materials = (document.materials ?? []).map(material);
		const defaultSlot = materials.length;
		materials.push(material());

		const meshes = (document.meshes ?? []).map((mesh) => ({
			primitives: mesh.primitives.map((source) => {
				const slot = source.material ?? defaultSlot;
				const surface = materials[slot];
				assert(surface, 'Missing model material slot');
				return readPrimitive(source, reader, buffers, slot, surface.unlit);
			}),
			morphWeights: mesh.weights ? Float32Array.from(mesh.weights) : undefined
		}));

		const childNodes = new Set<number>();
		const nodes = (document.nodes ?? []).map((node) => {
			const localTransform = identity();

			if (node.matrix !== undefined) {
				assert(node.matrix.length === 16, 'Invalid glTF node transform');
				localTransform.set(node.matrix);
			} else {
				const [x, y, z] = node.translation ?? [0, 0, 0];
				const [rx, ry, rz, rw] = node.rotation ?? [0, 0, 0, 1];
				const [sx, sy, sz] = node.scale ?? [1, 1, 1];
				compose(localTransform, x, y, z, rx, ry, rz, rw, sx, sy, sz);
			}

			const children = node.children ?? [];

			for (const child of children) {
				childNodes.add(child);
			}

			return {
				children,
				localTransform,
				mesh: node.mesh,
				skin: node.skin,
				morphWeights: node.weights ? Float32Array.from(node.weights) : undefined
			};
		});

		const scene = document.scenes?.[document.scene ?? 0];
		const roots =
			scene === undefined
				? nodes.flatMap((_, index) => (childNodes.has(index) ? [] : [index]))
				: (scene.nodes ?? []);
		const envelope = { nodes, meshes, roots };
		const bounds = modelBounds(envelope);
		const skins = (document.skins ?? []).map((skin) => ({
			joints: Uint32Array.from(skin.joints),
			inverseBindMatrices:
				skin.inverseBindMatrices === undefined
					? Float32Array.from(skin.joints.flatMap(() => [...identity()]))
					: reader.floats(skin.inverseBindMatrices)
		}));
		const clips = (document.animations ?? []).map((source) => animation(source, reader));
		const images = await readImages(document, reader, url);

		try {
			const textures = (document.textures ?? []).map((texture) => {
				const image = images[texture.source ?? -1];
				assert(image, 'Missing glTF texture image');
				const sampler = document.samplers?.[texture.sampler ?? -1];

				return {
					image,
					wrapS: sampler?.wrapS ?? TextureWrap.Repeat,
					wrapT: sampler?.wrapT ?? TextureWrap.Repeat,
					minFilter: sampler?.minFilter ?? TextureFilter.Linear,
					magFilter: sampler?.magFilter ?? TextureFilter.Linear
				};
			});
			const used = new Set(textures.map(({ image }) => image));

			for (const image of images) {
				if (!used.has(image)) {
					image.close();
				}
			}

			const model = {
				...envelope,
				buffers,
				bounds,
				materials,
				textures,
				skins,
				clips,
				materialSlots: Uint32Array.from(materials.keys())
			};

			await this.prepare?.(model);
			return model;
		} catch (error) {
			for (const image of images) {
				image.close();
			}

			throw error;
		}
	}

	public dispose(model: ModelAsset): void {
		try {
			this.release?.(model);
		} finally {
			for (const image of new Set(model.textures.map((texture) => texture.image))) {
				image.close();
			}
		}
	}
}
