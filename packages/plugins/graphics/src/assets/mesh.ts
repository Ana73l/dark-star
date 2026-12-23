import {
	assetType,
	isAssetDescriptor,
	type AssetDescriptor,
	type AssetId,
	type AssetIds
} from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

import {
	box,
	capsule,
	cone,
	cylinder,
	GeometryKind,
	GeometryType,
	plane,
	quad,
	sphere,
	torus,
	type BoxOptions,
	type CapsuleOptions,
	type CylinderOptions,
	type GeometryDescriptor,
	type PlaneOptions,
	type QuadOptions,
	type SphereOptions,
	type TorusOptions
} from '../geometry/geometry';
import {
	IDENTITY_MATRIX,
	multiply,
	transformable,
	type Matrix4,
	type Transformable
} from '../geometry/transform';

import type { ModelDescriptor } from './files';
import {
	describeAutoLods,
	describeLods,
	MESH_KEY,
	resolveLods,
	type AutoLodLevel,
	type LodLevel,
	type LodPlan,
	type LodThreshold
} from './lods';
import { defaultMaterial, MaterialType, type MaterialDescriptor } from './material';

/**
 * Placement data for a mesh before its geometry and material IDs are resolved.
 * The asset manager keeps the corresponding descriptors in {@link MeshInputs}.
 */
export type MeshSource = {
	/**
	 * One column-major matrix per part, relative to the mesh origin.
	 */
	readonly transforms: readonly Matrix4[];

	/** Explicit selection thresholds, one per alternative model. */
	readonly lods?: readonly LodThreshold[];

	/** Triangle targets for generating alternatives from this mesh on load. */
	readonly autoLods?: readonly AutoLodLevel[];
};

/**
 * Geometry and material dependencies in part order.
 *
 * @remarks
 * Each list has one entry for every transform in {@link MeshSource}. Repeated
 * entries retain their position in the list and resolve to the same asset ID.
 */
export type MeshInputs = {
	/**
	 * Shape used by each part before applying its local transform.
	 */
	readonly geometries: readonly GeometryDescriptor[];

	/**
	 * Surface assigned to each part, including any default surfaces.
	 */
	readonly materials: readonly MaterialDescriptor[];

	/** Complete alternatives in threshold order, retained by the base mesh. */
	readonly lodModels?: readonly (MeshDescriptor | ModelDescriptor)[];
};

/**
 * Identifies composite meshes in an asset manager.
 *
 * @remarks
 * {@link registerGraphicsLoaders} installs {@link loadMesh} for this type.
 * Use {@link mesh} to declare a mesh with matching part and dependency lists.
 */
export const MeshType = assetType<MeshSource, MeshInputs>(MESH_KEY);

/**
 * A reusable mesh declaration containing local transforms and asset references.
 *
 * @remarks
 * Transforming a mesh returns a new descriptor with the operation applied to
 * every part. The original geometry and material descriptors remain shared.
 */
export interface MeshDescriptor
	extends AssetDescriptor<MeshSource, MeshInputs>, Transformable<MeshDescriptor> {
	/**
	 * Sources used to resolve each part's geometry and material before loading the mesh.
	 */
	readonly dependencies: MeshInputs;
}

/**
 * One drawable part of a loaded mesh. Both asset IDs belong to the manager
 * that loaded the mesh and remain valid while the mesh is loaded.
 */
export interface MeshPart {
	/**
	 * ID used to look up this part's vertex and index buffers in {@link GraphicsStores.geometries}.
	 */
	readonly geometry: AssetId;

	/**
	 * ID used to look up the surface and its texture references in {@link GraphicsStores.materials}.
	 */
	readonly material: AssetId;

	/**
	 * Matrix that maps geometry positions into the mesh's local coordinate space.
	 */
	readonly transform: Matrix4;
}

/**
 * The ordered parts produced when an asset manager loads a {@link MeshDescriptor}.
 *
 * @remarks
 * A renderer can upload a geometry once and reuse its buffers for each part
 * that references the same geometry ID, even when the parts use different materials.
 */
export interface MeshAsset {
	/**
	 * Parts in declaration order, including the expanded parts of nested meshes.
	 */
	readonly parts: readonly MeshPart[];

	/** Complete replacements for this mesh, with IDs in the same asset manager. */
	readonly lods?: readonly LodLevel<AssetId>[];

	/** Automatic targets for a renderer to apply after assembling all parts. */
	readonly autoLods?: readonly AutoLodLevel[];
}

/**
 * Pairs each local transform with its resolved geometry and material IDs.
 *
 * @remarks
 * The asset manager calls this loader after all dependencies are ready.
 * Each part retains its matrix so that repeated shapes share vertex buffers.
 *
 * @param source - Local transforms in declaration order.
 * @param inputs - Geometry and material IDs resolved by the same manager.
 * @returns A frozen mesh whose parts are ready for a renderer to consume.
 * @throws If the number of transforms, geometries or materials differs.
 */
export const loadMesh = (
	{ transforms, lods, autoLods }: MeshSource,
	{ geometries, materials, lodModels }: AssetIds<MeshInputs>
): MeshAsset => {
	assert(
		transforms.length === geometries.length && transforms.length === materials.length,
		'Expected one geometry and material per transform'
	);

	const parts = transforms.map((transform, index) =>
		Object.freeze({
			geometry: geometries[index],
			material: materials[index],
			transform
		})
	);

	const levels = resolveLods(lods, lodModels);

	return Object.freeze({
		parts: Object.freeze(parts),
		...(levels && { lods: levels }),
		...(autoLods && { autoLods })
	});
};

/**
 * @internal
 *
 * Snapshots the part lists and composes subsequent transforms with each part's
 * existing placement. The callback closes over the frozen dependency lists
 * so later edits to the builder cannot change an existing mesh.
 *
 * @param transforms - Owned list of local transforms in part order.
 * @param inputs - Source descriptors aligned with the transform list.
 * @param settings - Optional explicit thresholds or automatic simplification targets.
 * @returns A mesh that can be reused or placed inside another mesh.
 */
const describe = (
	transforms: Matrix4[],
	inputs: MeshInputs,
	settings?: LodPlan['settings']
): MeshDescriptor => {
	const asset = MeshType({ transforms: Object.freeze(transforms), ...settings }, inputs);

	assert(asset.dependencies, 'Missing mesh inputs');

	const dependencies = asset.dependencies;

	return transformable(asset, (next) =>
		describe(
			transforms.map((m) => multiply(next, m)),
			dependencies,
			settings
		)
	) as MeshDescriptor;
};

/**
 * @internal
 *
 * Distinguishes a composite mesh from a geometry by its loader key.
 * This also recognizes meshes created by a different copy of the package.
 *
 * @param part - Descriptor passed to {@link MeshBuilder.add}.
 * @returns True when the descriptor supplies complete mesh parts.
 */
const isMesh = (part: GeometryDescriptor | MeshDescriptor): part is MeshDescriptor => {
	return part.type === MeshType.type;
};

/**
 * Assembles a mesh from primitive shapes, custom geometry and other meshes.
 *
 * @remarks
 * Each call appends parts in local space. Call {@link MeshBuilder.build} to
 * capture the current parts, then keep adding to the builder to create variants.
 * Reusing a shape or material descriptor allows the asset manager to share it
 * between parts and between meshes.
 *
 * @example
 * ```ts
 * import { material, mesh, sphere } from '@dark-star/graphics';
 *
 * const paint = material({ color: 0x496db8 });
 * const joint = sphere({ radius: 0.2 });
 * const axle = mesh()
 * 	.box({ width: 2, height: 0.1, depth: 0.1 }, paint)
 * 	.add(joint.translate(-1, 0, 0), paint)
 * 	.add(joint.translate(1, 0, 0), paint)
 * 	.build();
 * ```
 */
export class MeshBuilder {
	/**
	 * @private
	 *
	 * Unplaced source descriptors in the order parts were added.
	 */
	readonly #geometries: GeometryDescriptor[] = [];

	/**
	 * @private
	 *
	 * One surface per part, with omitted materials resolved at insertion time.
	 */
	readonly #materials: MaterialDescriptor[] = [];

	/**
	 * @private
	 *
	 * Local placements stored separately so repeated parts share their source geometry.
	 */
	readonly #transforms: Matrix4[] = [];

	/** Alternatives apply to the entire mesh, including all of its parts. */
	#lods?: LodPlan;

	/**
	 * Appends one shape and its surface to the mesh.
	 *
	 * @remarks
	 * If the shape has a transform, the builder moves it onto the part and keeps
	 * a reference to the original geometry. This avoids baking a new vertex buffer
	 * for every placement of a shared shape.
	 *
	 * @param geometry - A primitive or custom geometry descriptor.
	 * @param material - Surface for this part. Defaults to {@link defaultMaterial}.
	 * @returns This builder for chaining.
	 */
	public add(geometry: GeometryDescriptor, material?: MaterialDescriptor): this;

	/**
	 * Appends all parts from an existing mesh in their original order.
	 *
	 * @param mesh - Mesh whose parts retain their local transforms and materials.
	 * @returns This builder for chaining.
	 */
	public add(mesh: MeshDescriptor): this;

	/**
	 * Adds a shape with an optional surface or includes a complete mesh with
	 * its existing materials. In both cases the builder preserves part order.
	 *
	 * @throws If a descriptor has the wrong type or a mesh receives an extra material.
	 */
	public add(part: GeometryDescriptor | MeshDescriptor, surface?: MaterialDescriptor): this {
		assert(isAssetDescriptor(part), 'Expected a geometry or mesh descriptor');

		if (isMesh(part)) {
			assert(surface === undefined, 'A mesh already defines its materials');
			assert(
				!part.data.lods && !part.data.autoLods,
				'Declare LOD levels on the complete mesh, not on individual parts'
			);

			const { geometries, materials } = part.dependencies;

			for (let i = 0; i < part.data.transforms.length; i++) {
				this.#append(geometries[i], materials[i], part.data.transforms[i]);
			}

			return this;
		}

		assert(part.type === GeometryType.type, 'Expected a geometry descriptor');
		assert(
			surface === undefined ||
				(isAssetDescriptor(surface) && surface.type === MaterialType.type),
			'Expected a material descriptor'
		);

		if (part.data.kind === GeometryKind.Transform) {
			const source = part.dependencies?.source;

			assert(source, 'Missing geometry source');

			this.#append(source, surface ?? defaultMaterial, part.data.matrix);
		} else {
			this.#append(part, surface ?? defaultMaterial, IDENTITY_MATRIX);
		}

		return this;
	}

	/**
	 * Appends a box with flat faces and separate UVs on each side.
	 *
	 * @param options - Width, height, depth and local placement of the box.
	 * @param material - Surface for this part. Defaults to {@link defaultMaterial}.
	 * @returns This builder for chaining.
	 */
	public box(options?: BoxOptions, material?: MaterialDescriptor): this {
		return this.add(box(options), material);
	}

	/**
	 * Appends a horizontal rectangle on the XZ plane with its front facing +Y.
	 *
	 * @param options - Width along X, depth along Z and local placement of the plane.
	 * @param material - Surface for this part. Defaults to {@link defaultMaterial}.
	 * @returns This builder for chaining.
	 */
	public plane(options?: PlaneOptions, material?: MaterialDescriptor): this {
		return this.add(plane(options), material);
	}

	/**
	 * Appends a vertical rectangle on the XY plane with its front facing +Z.
	 *
	 * @param options - Width along X, height along Y and local placement of the quad.
	 * @param material - Surface for this part. Defaults to {@link defaultMaterial}.
	 * @returns This builder for chaining.
	 */
	public quad(options?: QuadOptions, material?: MaterialDescriptor): this {
		return this.add(quad(options), material);
	}

	/**
	 * Appends a smooth sphere with latitude rings and a UV seam along +X.
	 *
	 * @param options - Radius, segment count, ring count and local placement of the sphere.
	 * @param material - Surface for this part. Defaults to {@link defaultMaterial}.
	 * @returns This builder for chaining.
	 */
	public sphere(options?: SphereOptions, material?: MaterialDescriptor): this {
		return this.add(sphere(options), material);
	}

	/**
	 * Appends a cylinder with a smooth side and flat caps at both ends of the Y axis.
	 *
	 * @param options - Radius, height, segment count and local placement of the cylinder.
	 * @param material - Surface for this part. Defaults to {@link defaultMaterial}.
	 * @returns This builder for chaining.
	 */
	public cylinder(options?: CylinderOptions, material?: MaterialDescriptor): this {
		return this.add(cylinder(options), material);
	}

	/**
	 * Appends a cone with a flat base and a tip pointing along +Y.
	 *
	 * @param options - Base radius, height, segment count and local placement of the cone.
	 * @param material - Surface for this part. Defaults to {@link defaultMaterial}.
	 * @returns This builder for chaining.
	 */
	public cone(options?: CylinderOptions, material?: MaterialDescriptor): this {
		return this.add(cone(options), material);
	}

	/**
	 * Appends a capsule with hemispherical ends along Y. Each end adds one radius
	 * to the length of the straight section.
	 *
	 * @param options - Radius, straight height, subdivisions and local placement of the capsule.
	 * @param material - Surface for this part. Defaults to {@link defaultMaterial}.
	 * @returns This builder for chaining.
	 */
	public capsule(options?: CapsuleOptions, material?: MaterialDescriptor): this {
		return this.add(capsule(options), material);
	}

	/**
	 * Appends a circular tube around the Y axis. The ring and tube can have
	 * different subdivision counts.
	 *
	 * @param options - Ring radius, tube radius, subdivisions and local placement of the torus.
	 * @param material - Surface for this part. Defaults to {@link defaultMaterial}.
	 * @returns This builder for chaining.
	 */
	public torus(options?: TorusOptions, material?: MaterialDescriptor): this {
		return this.add(torus(options), material);
	}

	/**
	 * Sets explicit replacements for the complete mesh. Calling this again
	 * replaces the list without affecting previously built descriptors.
	 *
	 * @remarks
	 * All levels use the entity transform. Local placements on this builder apply
	 * to its own parts, so author each replacement with the same origin and units.
	 * The asset manager loads all levels when the base mesh is requested.
	 *
	 * @param levels - Coarser meshes or imported models ordered by increasing
	 * distance in world units or decreasing projected diameter in pixels.
	 * @returns This builder for chaining.
	 * @throws If the levels are empty, nested, unordered or mix both measurements.
	 */
	public lods(...levels: readonly LodLevel[]): this {
		this.#lods = describeLods(levels);

		return this;
	}

	/**
	 * Generates coarser versions of the complete mesh when the renderer loads it.
	 * The default levels target 50%, 20% and 5% of the original triangle count at
	 * projected diameters of 128, 48 and 16 pixels. The last LOD call wins.
	 *
	 * @param levels - Decreasing triangle ratios paired with increasing distances
	 * or decreasing projected diameters. Omit the list to use the defaults.
	 * @returns This builder for chaining before {@link MeshBuilder.build}.
	 * @throws If ratios or thresholds are invalid, unordered or use mixed units.
	 */
	public autoLods(...levels: readonly AutoLodLevel[]): this {
		this.#lods = describeAutoLods(levels);

		return this;
	}

	/**
	 * Captures the current parts in an immutable mesh descriptor.
	 *
	 * @remarks
	 * Building is synchronous. The manager generates vertex data and resolves
	 * materials later, when the application loads the descriptor's asset ID.
	 *
	 * @returns A snapshot that is independent of later builder changes.
	 * @throws If the builder contains no parts.
	 */
	public build(): MeshDescriptor {
		assert(this.#transforms.length > 0, 'A mesh needs at least one part');

		return describe(
			this.#transforms.slice(),
			{
				geometries: this.#geometries,
				materials: this.#materials,
				...(this.#lods?.models && { lodModels: this.#lods.models })
			},
			this.#lods?.settings
		);
	}

	/**
	 * @private
	 *
	 * Keeps the three part lists aligned at the same index.
	 *
	 * @param geometry - Base geometry shared across placements.
	 * @param material - Surface selected for this part.
	 * @param transform - Placement relative to the mesh origin.
	 */
	#append(geometry: GeometryDescriptor, material: MaterialDescriptor, transform: Matrix4): void {
		this.#geometries.push(geometry);
		this.#materials.push(material);
		this.#transforms.push(transform);
	}
}

/**
 * Starts an empty builder for a single shape or a multipart mesh.
 * Call {@link MeshBuilder.build} to create a reusable asset descriptor.
 *
 * @example
 * ```ts
 * import { mesh, unlit } from '@dark-star/graphics';
 *
 * const marker = mesh()
 * 	.box({}, unlit({ color: 0xff8800 }))
 * 	.build();
 * ```
 */
export const mesh = (): MeshBuilder => new MeshBuilder();
