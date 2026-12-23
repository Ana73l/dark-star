import type { AssetManager, AssetStore } from '@dark-star/assets';

import type { GeometryAsset } from '../geometry/geometry';
import { registerGeometryLoader } from '../geometry/geometry-loader';

import { loadMaterial, MaterialType, type MaterialAsset } from './material';
import { loadMesh, MeshType, type MeshAsset } from './mesh';

/**
 * Read access to procedural assets loaded by one asset manager.
 *
 * @remarks
 * Look up each part's geometry and material using the stores from the same
 * manager as the mesh. A store returns `undefined` for an unloaded ID or an
 * ID owned by a different loader in that manager.
 */
export interface GraphicsStores {
	/**
	 * Vertex attributes, triangle indices and local bounds indexed by geometry ID.
	 */
	readonly geometries: AssetStore<GeometryAsset>;

	/**
	 * Linear surface colors, shading parameters and texture IDs indexed by material ID.
	 */
	readonly materials: AssetStore<MaterialAsset>;

	/**
	 * Ordered parts and their local transforms indexed by mesh ID.
	 */
	readonly meshes: AssetStore<MeshAsset>;
}

/**
 * Installs the geometry, material and mesh loaders on an asset manager.
 *
 * @remarks
 * Call once during setup. Loading a mesh resolves the geometry and material
 * for each part before the mesh becomes available. The CPU loaders work
 * without an ECS world or a graphics context.
 *
 * Install separate decoders for {@link TextureType} and {@link ModelType} when
 * using external files. Loading a material also loads its texture dependencies.
 * A world using the native renderer already has loaders for all these types.
 *
 * @param assets - Manager that will own the generated assets and their IDs.
 * @returns Typed stores for looking up ready assets throughout the manager's lifetime.
 * @throws If the manager is disposed or a loader for one of these types already exists.
 *
 * @example
 * ```ts
 * import { AssetManager } from '@dark-star/assets';
 * import { mesh, registerGraphicsLoaders } from '@dark-star/graphics';
 *
 * const assets = new AssetManager();
 * const stores = registerGraphicsLoaders(assets);
 * const { crate } = await assets.preload({ crate: mesh().box().build() });
 * const part = stores.meshes.get(crate)?.parts[0];
 *
 * if (part) {
 * 	console.log(stores.geometries.get(part.geometry)?.bounds);
 * }
 *
 * assets.dispose();
 * ```
 */
export const registerGraphicsLoaders = (assets: AssetManager): GraphicsStores => {
	return {
		geometries: registerGeometryLoader(assets),
		materials: assets.addLoader(MaterialType, { load: loadMaterial }),
		meshes: assets.addLoader(MeshType, { load: loadMesh })
	};
};
