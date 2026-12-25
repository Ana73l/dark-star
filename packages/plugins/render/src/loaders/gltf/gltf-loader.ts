import type { AssetLoader } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

import { ModelRig } from '../../animation/model-rig';
import { compose, identity } from '../../matrix';
import {
	AnimationChannel,
	AlphaMode,
	DEFAULT_ALPHA_CUTOFF,
	TextureFilter,
	TextureWrap,
	type AnimationClip,
	type AnimationTrack,
	type MaterialAsset,
	type ModelAsset,
	type TextureAsset,
	type TextureBinding,
	type TextureImage
} from '../../model';
import { modelBounds } from '../../model-traversal';
import { decodeBitmap, fetchFile } from '../texture';

import { Accessors } from './accessors';
import { readDds } from './dds';
import {
	GltfAccessorWidth,
	GltfAnimationPath,
	GltfInterpolation,
	type GltfDocument,
	type GltfTextureInfo
} from './document';
import { readPrimitive } from './geometry';

const GLB_MAGIC = 0x4654_6c67;
const GLB_VERSION = 2;
const GLB_HEADER_BYTES = 12;
const GLB_CHUNK_HEADER_BYTES = 8;

const GlbChunkType = {
	Json: 0x4e4f_534a,
	Binary: 0x004e_4942
} as const;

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

const closeImage = (image: TextureImage | undefined): void => {
	if (image && 'close' in image) {
		image.close();
	}
};

interface DecodedImage {
	readonly key?: string;
	readonly value: Promise<TextureImage>;
	image?: TextureImage;
	references: number;
}

/** Deduplicates requests and decoded images while any model uses their URL. */
class ImageCache {
	readonly #entries = new Map<string, DecodedImage>();

	public acquire(
		url: URL | undefined,
		compressed: boolean,
		read: () => Promise<TextureImage>
	): DecodedImage {
		const key = url && (compressed ? 'dds:' : 'bitmap:') + url.href;
		const cached = key === undefined ? undefined : this.#entries.get(key);

		if (cached) {
			cached.references++;
			return cached;
		}

		const entry: DecodedImage = { key, value: read(), references: 1 };

		if (key !== undefined) {
			this.#entries.set(key, entry);
		}

		void entry.value.then(
			(image) => {
				entry.image = image;

				if (entry.references === 0) {
					closeImage(image);
				}
			},
			() => this.#forget(entry)
		);
		return entry;
	}

	public release(entry: DecodedImage): void {
		if (--entry.references === 0) {
			this.#forget(entry);
			closeImage(entry.image);
		}
	}

	#forget(entry: DecodedImage): void {
		if (entry.key !== undefined && this.#entries.get(entry.key) === entry) {
			this.#entries.delete(entry.key);
		}
	}
}

const readTextures = async (
	document: GltfDocument,
	reader: Accessors,
	url: URL,
	blockTextures: boolean,
	cache: ImageCache
): Promise<{ textures: TextureAsset[]; images: DecodedImage[] }> => {
	const bitmaps = new Map<number, DecodedImage>();
	const blocks = new Map<number, DecodedImage>();

	const acquire = (id: number, compressed: boolean): Promise<TextureImage> => {
		const leases = compressed ? blocks : bitmaps;
		let entry = leases.get(id);

		if (!entry) {
			const image = document.images?.[id];
			assert(image, 'Missing glTF texture image');
			const location = image.uri === undefined ? undefined : new URL(image.uri, url);
			assert(location || image.bufferView !== undefined, 'Missing glTF image source');
			entry = cache.acquire(location, compressed, async () => {
				const response = location && (await fetchFile(location));

				if (compressed) {
					return readDds(
						response
							? new Uint8Array(await response.arrayBuffer())
							: reader.bytes(image.bufferView!)
					);
				}

				const blob = response
					? await response.blob()
					: new Blob([reader.bytes(image.bufferView!)], { type: image.mimeType });
				return decodeBitmap(blob);
			});
			leases.set(id, entry);
		}

		return entry.value;
	};

	const readImage = async (
		source: number | undefined,
		dds: number | undefined
	): Promise<TextureImage> => {
		if (dds !== undefined && blockTextures) {
			try {
				return await acquire(dds, true);
			} catch (error) {
				if (source === undefined) {
					throw error;
				}
			}
		}

		assert(
			source !== undefined,
			dds === undefined
				? 'Missing glTF texture image'
				: 'A GPU with BC texture support is required for this DDS texture'
		);
		return acquire(source, false);
	};

	const results = await Promise.allSettled(
		(document.textures ?? []).map(async (texture) => {
			const image = await readImage(
				texture.source,
				texture.extensions?.MSFT_texture_dds?.source
			);
			const sampler = document.samplers?.[texture.sampler ?? -1];

			return {
				image,
				wrapS: sampler?.wrapS ?? TextureWrap.Repeat,
				wrapT: sampler?.wrapT ?? TextureWrap.Repeat,
				minFilter: sampler?.minFilter ?? TextureFilter.Linear,
				magFilter: sampler?.magFilter ?? TextureFilter.Linear
			};
		})
	);
	const textures: TextureAsset[] = [];
	const errors: unknown[] = [];

	for (const result of results) {
		if (result.status === 'fulfilled') {
			textures.push(result.value);
		} else {
			errors.push(result.reason);
		}
	}

	const images = [...bitmaps.values(), ...blocks.values()];

	if (errors.length !== 0) {
		for (const image of images) {
			cache.release(image);
		}
		throw new AggregateError(errors, 'Could not decode glTF textures');
	}

	return { textures, images };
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
		alphaCutoff: source.alphaCutoff ?? DEFAULT_ALPHA_CUTOFF,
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

const outputWidths = {
	[AnimationChannel.Translation]: GltfAccessorWidth.VEC3,
	[AnimationChannel.Rotation]: GltfAccessorWidth.VEC4,
	[AnimationChannel.Scale]: GltfAccessorWidth.VEC3,
	[AnimationChannel.Weights]: GltfAccessorWidth.SCALAR
} as const satisfies Record<AnimationChannel, GltfAccessorWidth>;

/**
 * Decodes the animation tracks available for playback and pose sampling.
 *
 * @remarks
 * Channels that reference the same time accessor retain the same array so
 * timeline compilation can group them for a single key search. Channels
 * without a target node are skipped.
 *
 * @param source - glTF animation containing channel targets and sampler references.
 * @param reader - Accessor reader shared by the model's meshes and animations.
 * @returns A clip whose duration in seconds is the latest retained key time.
 * @throws When a sampler is missing, a channel or interpolation mode is
 * unsupported, or an accessor has the wrong width for its channel.
 */
const animation = (
	source: NonNullable<GltfDocument['animations']>[number],
	reader: Accessors
): AnimationClip => {
	const tracks: AnimationTrack[] = [];
	const { accessors } = reader.document;
	let duration = 0;

	for (const { sampler, target } of source.channels) {
		if (target.node === undefined) {
			continue;
		}

		const config = source.samplers[sampler];
		assert(config, 'Missing glTF animation sampler');
		assert(Object.hasOwn(GltfAnimationPath, target.path), 'Unsupported glTF animation channel');

		const { interpolation } = config;
		assert(
			interpolation === undefined || Object.hasOwn(GltfInterpolation, interpolation),
			'Unsupported glTF animation interpolation'
		);

		const channel = GltfAnimationPath[target.path];
		const input = accessors?.[config.input];
		const output = accessors?.[config.output];

		assert(
			input && GltfAccessorWidth[input.type] === GltfAccessorWidth.SCALAR,
			'Expected scalar glTF animation times'
		);
		assert(
			output && GltfAccessorWidth[output.type] === outputWidths[channel],
			'Invalid glTF animation output type'
		);

		const times = reader.floats(config.input);
		duration = Math.max(duration, times[times.length - 1]);

		tracks.push({
			node: target.node,
			channel,
			interpolation:
				interpolation === undefined
					? GltfInterpolation.LINEAR
					: GltfInterpolation[interpolation],
			times,
			values: reader.floats(config.output)
		});
	}

	return { name: source.name ?? '', duration, tracks };
};

/**
 * Loads glTF 2.0 JSON and GLB into the native model format.
 *
 * @remarks
 * Resolves external buffers and images relative to the model URL, packs the
 * vertex data, and shares external images across models loaded by this instance.
 * Use {@link GltfLoader.dispose} to release the images if you use the loader
 * independently of an asset manager.
 */
export class GltfLoader implements AssetLoader<ModelAsset> {
	/**
	 * @private
	 *
	 * Shares in-flight requests and decoded external images across models loaded
	 * by this instance. Each base model holds its references until disposal.
	 */
	readonly #images = new ImageCache();

	/**
	 * @private
	 *
	 * Image references acquired by each decoded model. Its generated levels
	 * reuse the same textures without acquiring additional references.
	 */
	readonly #modelImages = new WeakMap<ModelAsset, readonly DecodedImage[]>();

	/**
	 * Creates a loader with an image cache shared across its model requests.
	 *
	 * @param release - Releases the renderer's GPU state for a decoded model.
	 * @param prepare - Warms renderer resources before the decoded model becomes available.
	 * @param blockTextures - Reports whether the destination supports BC textures.
	 */
	public constructor(
		public readonly release?: (model: ModelAsset) => void,
		public readonly prepare?: (model: ModelAsset) => Promise<void> | undefined,
		public readonly blockTextures?: () => boolean
	) {}

	/**
	 * Fetches a glTF or GLB model and prepares its full-detail geometry.
	 *
	 * @remarks
	 * While packing the mesh, the loader can reorder indexed, rigid triangles
	 * to improve vertex reuse. Blended surfaces and primitives with separate
	 * deformation streams preserve the original face order.
	 *
	 * Automatic LOD generation runs in the renderer's model descriptor loader
	 * after this call resolves. This lets the renderer bake selected animation
	 * clips before evaluating how a simpler mesh deforms.
	 *
	 * @param url - Absolute URL used to resolve the model's external buffers and images.
	 * @returns The decoded model with its geometry, scene nodes, materials, skins
	 * and animation clips. Call {@link GltfLoader.dispose} when releasing a model
	 * loaded independently of the asset manager.
	 * @throws When a required file cannot be loaded, the document uses an unsupported
	 * required extension or the decoded model fails validation or preparation.
	 */
	public async load(url: URL): Promise<ModelAsset> {
		const response = await fetchFile(url);
		const { document, binary } = readDocument(await response.arrayBuffer());
		assert(document.asset?.version === '2.0', 'Expected a glTF 2.0 asset');

		for (const extension of document.extensionsRequired ?? []) {
			assert(
				extension === 'KHR_materials_unlit' ||
					extension === 'KHR_mesh_quantization' ||
					extension === 'MSFT_texture_dds',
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
				return readPrimitive(
					source,
					reader,
					buffers,
					slot,
					surface.unlit,
					surface.alphaMode !== AlphaMode.Blend
				);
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
		const { textures, images } = await readTextures(
			document,
			reader,
			url,
			this.blockTextures?.() ?? true,
			this.#images
		);

		try {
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

			ModelRig.prepare(model, document.nodes ?? []);
			await this.prepare?.(model);
			this.#modelImages.set(model, images);
			return model;
		} catch (error) {
			for (const image of images) {
				this.#images.release(image);
			}

			throw error;
		}
	}

	/**
	 * Releases the model's renderer state and its references to decoded images.
	 *
	 * @remarks
	 * The release callback runs before the image references are returned to the
	 * cache. Models that share an external image keep their own references until
	 * they are disposed, even if another model's release callback throws.
	 *
	 * @param model - Full-detail asset returned by this loader's `load` method.
	 */
	public dispose(model: ModelAsset): void {
		const images = this.#modelImages.get(model);
		this.#modelImages.delete(model);

		try {
			this.release?.(model);
		} finally {
			if (images) {
				for (const image of images) {
					this.#images.release(image);
				}
			}
		}
	}
}
