import type { AssetId, AssetStore } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';
import type { GeometryAsset, MaterialAsset as Surface, MeshAsset } from '@dark-star/graphics';

import {
	AlphaMode,
	DEFAULT_ALPHA_CUTOFF,
	type MaterialAsset,
	type ModelAsset,
	type ModelMesh,
	type ModelNode,
	type TextureAsset,
	type TextureBinding
} from '../model';
import { modelBounds } from '../model-traversal';

import { bindGeometry, packGeometry, type PackedGeometry } from './geometry';

/** @internal Maps the graphics material's linear factors and texture IDs to one model's slots. */
const surfaceMaterial = (
	surface: Surface,
	bind: (id?: AssetId) => TextureBinding | undefined
): MaterialAsset => ({
	baseColor: surface.color,
	emissive: surface.emissive,
	metallic: surface.metallic,
	roughness: surface.roughness,
	alphaMode: surface.color[3] < 1 ? AlphaMode.Blend : AlphaMode.Opaque,
	alphaCutoff: DEFAULT_ALPHA_CUTOFF,
	doubleSided: surface.doubleSided,
	unlit: surface.unlit,
	normalScale: 1,
	occlusionStrength: 1,
	baseColorTexture: bind(surface.baseColorTexture),
	metallicRoughnessTexture: bind(surface.metallicRoughnessTexture),
	normalTexture: bind(surface.normalTexture),
	occlusionTexture: bind(surface.occlusionTexture),
	emissiveTexture: bind(surface.emissiveTexture)
});

/**
 * @internal
 *
 * Compiles the parts of a procedural mesh into the model format consumed by both backends.
 * Packing is shared across meshes while the source geometry is loaded. A geometry
 * without normals can have two layouts because lit faces require generated normals.
 *
 * @param geometries - Vertex streams resolved by the manager.
 * @param surfaces - Linear material factors with manager-local texture IDs.
 * @param images - Ready textures retained by their material dependencies.
 * @returns A compiler scoped to these stores. No stores are consulted during drawing.
 */
export const createMeshCompiler = (
	geometries: AssetStore<GeometryAsset>,
	surfaces: AssetStore<Surface>,
	images: AssetStore<TextureAsset>
) => {
	const packed = new WeakMap<GeometryAsset, PackedGeometry>();
	const flat = new WeakMap<GeometryAsset, PackedGeometry>();

	return ({ parts }: MeshAsset): ModelAsset => {
		const buffers: Uint8Array<ArrayBuffer>[] = [];
		const nodes: ModelNode[] = [];
		const meshes: ModelMesh[] = [];
		const materials: MaterialAsset[] = [];
		const textures: TextureAsset[] = [];
		const slots = new Map<AssetId, number>();
		const bindings = new Map<AssetId, TextureBinding>();
		const geometrySlots = new Map<PackedGeometry, Map<number, number>>();

		const bind = (id?: AssetId): TextureBinding | undefined => {
			if (id === undefined) {
				return;
			}

			let binding = bindings.get(id);

			if (!binding) {
				const image = images.get(id);
				assert(image, 'Missing mesh texture');

				binding = { texture: textures.push(image) - 1, texCoord: 0 };
				bindings.set(id, binding);
			}

			return binding;
		};

		for (const part of parts) {
			const geometry = geometries.get(part.geometry);
			const surface = surfaces.get(part.material);
			assert(geometry && surface, 'Missing mesh geometry or material');

			let slot = slots.get(part.material);

			if (slot === undefined) {
				slot = materials.push(surfaceMaterial(surface, bind)) - 1;
				slots.set(part.material, slot);
			}

			const cache = !geometry.normals && !surface.unlit ? flat : packed;
			let data = cache.get(geometry);

			if (!data) {
				data = packGeometry(geometry, surface.unlit);
				cache.set(geometry, data);
			}

			let variants = geometrySlots.get(data);

			if (!variants) {
				variants = new Map();
				geometrySlots.set(data, variants);
			}

			let mesh = variants.get(slot);

			if (mesh === undefined) {
				const primitive = bindGeometry(data, buffers, slot);
				mesh = meshes.push({ primitives: [primitive] }) - 1;
				variants.set(slot, mesh);
			}

			nodes.push({ mesh, children: [], localTransform: Float32Array.from(part.transform) });
		}

		const tree = { nodes, meshes, roots: Array.from(nodes.keys()) };

		return {
			...tree,
			bounds: modelBounds(tree),
			buffers,
			materials,
			materialSlots: Uint32Array.from(materials.keys()),
			textures,
			skins: [],
			clips: []
		};
	};
};
