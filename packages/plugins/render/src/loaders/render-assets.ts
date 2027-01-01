import type { AssetManager, AssetStore } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';
import {
	loadMaterial,
	loadMesh,
	loadParticleEffect,
	ParticleEffectType,
	MaterialType,
	MeshType,
	ModelType,
	registerGeometryLoader,
	resolveLods,
	SkyTextureType,
	SpriteType,
	TextureType,
	type LodLevel
} from '@dark-star/graphics';

import { ClipLibrary, type AnimationClipLibrary } from '../animation/animation-clips.resource';
import { bakeBones, modelAnimations } from '../animation/baked-bones';
import { prepareMaskedMips } from '../graphics/masked-mips';
import type { ModelAsset, TextureAsset } from '../model';
import { registerModelLods, type LodConfig, type ModelLods } from '../model-lods';
import { prepareEffect } from '../particles/visual';
import type { ModelLod } from '../render-options';
import type { SpriteFrame } from '../scene/sprite-batches';

import { registerAnimationClips } from './animation-clips';
import { generateLods } from './auto-lods';
import { GltfLoader } from './gltf/gltf-loader';
import { createMeshCompiler } from './mesh';
import { resolveSky, type SkyImage } from './sky';
import { disposeTexture, loadTexture } from './texture';

interface RenderAssetOptions {
	/** URL-based LOD chains from the renderer configuration. */
	readonly lods?: readonly ModelLod[];
	/** World-local metadata shared with animation systems. */
	readonly clips?: AnimationClipLibrary;
	/** Releases sprite storage when the last image dependency unloads. */
	readonly releaseTexture?: (texture: TextureAsset) => void;
	/** Drops a sky's GPU texture independently of its source images. */
	readonly releaseSky?: (sky: SkyImage) => void;
}

/**
 * @internal
 *
 * Installs the renderer's asset loaders and model lookup tables for one world.
 *
 * @remarks
 * URLs, model descriptors and procedural meshes share an asset ID space.
 * The model catalog resolves IDs when membership or readiness changes, so
 * instance extraction can use dense model indices.
 *
 * A descriptor requesting automatic LODs generates them during loading.
 * Imported models bake selected clips first so the reducer can evaluate
 * deformation. The generated levels share the base model's animation data
 * and lifetime. Explicit alternatives are separate assets with their own IDs.
 *
 * @param assets - The world's asset manager.
 * @param release - Drops camera batches and GPU uploads for a released model.
 * @param supportsBlocks - Queries block texture support after backend initialization.
 * @param options - Configured LOD chains, clip metadata and texture cleanup callbacks.
 * @returns World-local stores for models, LODs, sprites, skies and animation clips.
 */
export const registerRenderAssets = (
	assets: AssetManager,
	release: (model: ModelAsset) => void,
	supportsBlocks: () => boolean,
	options: RenderAssetOptions = {}
) => {
	const { clips = new ClipLibrary(), releaseTexture, releaseSky } = options;
	const alternatives = new WeakMap<ModelAsset, LodConfig>();

	/**
	 * Releases the GPU resources of generated levels before their base model.
	 *
	 * @remarks
	 * Generated levels share decoded images with the base model. The base
	 * loader releases those images once. An explicit alternative has its
	 * own asset ID, so the asset manager handles its disposal separately.
	 *
	 * @param model - Loaded model whose descriptor is being unloaded.
	 */
	const releaseModel = (model: ModelAsset): void => {
		const config = alternatives.get(model);
		if (config) {
			alternatives.delete(model);
			for (const { asset } of config.levels) {
				if (typeof asset !== 'number') {
					release(asset);
				}
			}
		}

		release(model);
	};

	const gltf = new GltfLoader(releaseModel, prepareMaskedMips, supportsBlocks);
	const urls = assets.addLoaders({ glb: gltf, gltf });
	const configured = options.lods && registerModelLods(assets, options.lods);

	/**
	 * Associates a loaded model with the alternatives used for camera selection.
	 *
	 * @remarks
	 * Projected diameters stay in framebuffer pixels. World distances are squared
	 * once at load time so the selection pass can compare squared distances
	 * without a square root per instance.
	 *
	 * @param model - Full-detail model used as the lookup key.
	 * @param lods - Optional ordered alternatives, either asset IDs or generated models.
	 * @returns The original model for publication through the asset manager.
	 */
	const withLods = (
		model: ModelAsset,
		lods?: readonly LodLevel<number | ModelAsset>[]
	): ModelAsset => {
		if (lods?.length) {
			alternatives.set(model, {
				projected: lods[0].maxProjectedDiameter !== undefined,
				levels: lods.map((level) => ({
					asset: level.model,
					threshold: level.maxProjectedDiameter ?? level.distance ** 2
				}))
			});
		}

		return model;
	};

	const textures = assets.addLoader(TextureType, {
		load: ({ url }) => loadTexture(assets.resolveURL(url), supportsBlocks()),
		dispose: (texture) => {
			releaseTexture?.(texture);
			disposeTexture(texture);
		}
	});

	const skies = assets.addLoader(SkyTextureType, {
		load: ({ projection }, { images }) => resolveSky(projection, images, textures),
		dispose: (sky) => {
			sky.released = true;
			releaseSky?.(sky);
		}
	});

	const sprites = assets.addLoader(SpriteType, {
		load: ({ region, pivot, pixelsPerUnit }, inputs): SpriteFrame => {
			const texture = textures.get(inputs.texture);
			assert(texture, 'Missing sprite texture');

			const { width, height } = texture.image;
			const x = region?.x ?? 0;
			const y = region?.y ?? 0;
			const w = region?.width ?? width;
			const h = region?.height ?? height;
			assert(x + w <= width && y + h <= height, 'Sprite region exceeds texture dimensions');

			return {
				texture,
				width: w / pixelsPerUnit,
				height: h / pixelsPerUnit,
				pivotX: pivot.x,
				pivotY: pivot.y,
				u: x / width,
				v: y / height,
				du: w / width,
				dv: h / height,
				revision: 0,
				count: 0
			};
		}
	});

	const files = assets.addLoader(ModelType, {
		load: async ({ url, lods, autoLods, bake }, { lodModels }) => {
			const levels = resolveLods(lods, lodModels);
			const model = await gltf.load(assets.resolveURL(url));

			try {
				if (bake) {
					bakeBones(model, bake.names, bake.fps);
				}

				if (!autoLods) {
					return withLods(model, levels);
				}

				const generated = generateLods(model, autoLods);
				const animation = modelAnimations.get(model);

				if (animation) {
					for (const level of generated) {
						modelAnimations.set(level.model, animation);
					}
				}

				return withLods(model, generated);
			} catch (error) {
				gltf.dispose(model);
				throw error;
			}
		},
		dispose: (model) => gltf.dispose(model)
	});

	const geometries = registerGeometryLoader(assets);
	const materials = assets.addLoader(MaterialType, { load: loadMaterial });
	const compile = createMeshCompiler(geometries, materials, textures);
	const meshes = assets.addLoader(MeshType, {
		load: (source, inputs) => {
			const mesh = loadMesh(source, inputs);
			const model = compile(mesh);
			if (mesh.autoLods) {
				return withLods(model, generateLods(model, mesh.autoLods));
			}

			return withLods(model, mesh.lods);
		},
		dispose: releaseModel
	});

	const models: AssetStore<ModelAsset> = {
		get revision() {
			return urls.revision + files.revision + meshes.revision;
		},

		get: (id) => urls.get(id) ?? files.get(id) ?? meshes.get(id)
	};

	const lods: ModelLods = {
		get: (id) => {
			const model = models.get(id);

			return (model && alternatives.get(model)) ?? configured?.get(id);
		}
	};

	const sequences = registerAnimationClips(assets, clips, sprites, models);
	const particles = assets.addLoader(ParticleEffectType, {
		load: (source, inputs) => prepareEffect(
			loadParticleEffect(source, inputs), sprites, sequences.spriteClips, models
		),
		dispose: (effect) => {
			effect.released = true;
		}
	});

	return { models, lods, sprites, skies, particles, ...sequences };
};
