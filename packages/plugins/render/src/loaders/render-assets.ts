import type { AssetManager, AssetStore } from '@dark-star/assets';
import {
	loadMaterial,
	loadMesh,
	MaterialType,
	MeshType,
	ModelType,
	registerGeometryLoader,
	resolveLods,
	TextureType,
	type LodLevel
} from '@dark-star/graphics';

import type { ModelAsset } from '../model';
import { registerModelLods, type LodConfig, type ModelLods } from '../model-lods';
import type { ModelLod } from '../render-options';

import { generateLods } from './auto-lods';
import { GltfLoader } from './gltf/gltf-loader';
import { createMeshCompiler } from './mesh';
import { disposeTexture, loadTexture } from './texture';

/**
 * @internal
 *
 * Installs the native loaders once per world. URL registrations, model descriptors
 * and mesh descriptors share an ID space. Only the model catalog reads these stores
 * when membership or readiness changes. Instance extraction uses dense model indices.
 *
 * @param assets - The world's asset manager.
 * @param release - Drops all camera batches and GPU uploads for an unloaded model.
 * @param supportsBlocks - Queries the backend after the canvas has initialized.
 * @param options - Existing URL-based LOD chains from the renderer configuration.
 */
export const registerRenderAssets = (
	assets: AssetManager,
	release: (model: ModelAsset) => void,
	supportsBlocks: () => boolean,
	options?: readonly ModelLod[]
): { models: AssetStore<ModelAsset>; lods: ModelLods } => {
	const alternatives = new WeakMap<ModelAsset, LodConfig>();

	// Explicit alternatives have independent lifetimes in the asset manager.
	// Only the base owns the decoded images shared by its generated levels.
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

	const gltf = new GltfLoader(releaseModel, undefined, supportsBlocks);
	const urls = assets.addLoaders({ glb: gltf, gltf });
	const configured = options && registerModelLods(assets, options);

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
		dispose: disposeTexture
	});

	const files = assets.addLoader(ModelType, {
		load: async ({ url, lods, autoLods }, { lodModels }) => {
			const levels = resolveLods(lods, lodModels);
			const model = await gltf.load(assets.resolveURL(url));

			try {
				return withLods(model, autoLods ? await generateLods(model, autoLods) : levels);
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
				return generateLods(model, mesh.autoLods).then((levels) => withLods(model, levels));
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

	return { models, lods };
};
