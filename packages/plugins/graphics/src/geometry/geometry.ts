import { assetType, type AssetDescriptor } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

import {
	IDENTITY_MATRIX,
	multiply,
	placement,
	transformable,
	type Matrix4,
	type Transformable,
	type TransformOptions,
	type Vector3
} from './transform';

const DEFAULT_DIMENSION = 1;
const DEFAULT_RADIUS = 0.5;
const DEFAULT_RADIAL_SEGMENTS = 32;
const DEFAULT_SPHERE_RINGS = 16;
const DEFAULT_CAPSULE_RINGS = 8;
const DEFAULT_TUBE_SEGMENTS = 12;
const DEFAULT_TUBE_RADIUS_RATIO = 0.25;

const MIN_RADIAL_SEGMENTS = 3;
const MIN_SPHERE_RINGS = 2;
const MIN_CAPSULE_RINGS = 1;

/**
 * Triangle geometry expressed as tightly packed vertex attributes in local space.
 *
 * @remarks
 * Attribute values for vertex `i` occupy the same logical row across all supplied
 * buffers. A position uses three consecutive floats, while a UV uses two.
 * Each optional attribute must describe every vertex.
 *
 * {@link geometry} retains the arrays by reference. Keep their contents unchanged
 * for the lifetime of the descriptor and any loaded assets that use it.
 */
export interface GeometryData {
	/**
	 * XYZ coordinates in vertex order. The vertex count is `positions.length / 3`.
	 * At least one triangle is required.
	 */
	readonly positions: Float32Array;

	/**
	 * Unit XYZ surface directions used for lighting. Duplicate vertices along sharp
	 * edges when adjacent faces need different normals.
	 */
	readonly normals?: Float32Array;

	/**
	 * Four values per vertex. XYZ gives the tangent direction and W supplies the
	 * handedness used to reconstruct the bitangent for normal mapping.
	 */
	readonly tangents?: Float32Array;

	/**
	 * Primary UV pairs, one per vertex. A texture seam can use two vertices with
	 * the same position and different UVs.
	 */
	readonly uvs?: Float32Array;

	/**
	 * Optional second set of UV pairs for textures with an independent mapping.
	 */
	readonly uvs2?: Float32Array;

	/**
	 * Linear RGBA multipliers in vertex order. A value of one in each channel
	 * preserves the material's base color and opacity.
	 */
	readonly colors?: Float32Array;

	/**
	 * Zero-based vertex indices grouped into counterclockwise triangles as viewed
	 * from the front. When omitted, each consecutive group of three vertices forms
	 * one triangle.
	 */
	readonly indices?: Uint16Array | Uint32Array;
}

/**
 * Loaded triangle data with bounds computed from the stored vertex positions.
 * The bounds include placement baked into a standalone geometry. Apply a mesh
 * part's local transform separately when computing the bounds of a complete mesh.
 */
export interface GeometryAsset extends GeometryData {
	/**
	 * Minimum and maximum XYZ coordinates of the axis-aligned box enclosing
	 * the position buffer, including any vertices unused by the index buffer.
	 */
	readonly bounds: { readonly min: Vector3; readonly max: Vector3 };
}

/**
 * Dimensions and placement of a box centered on the origin before transformation.
 */
export interface BoxOptions extends TransformOptions {
	/**
	 * Full extent along the X axis before placement. Must be finite and positive.
	 *
	 * @defaultValue `1`
	 */
	readonly width?: number;

	/**
	 * Full extent along the Y axis before placement. Must be finite and positive.
	 *
	 * @defaultValue `1`
	 */
	readonly height?: number;

	/**
	 * Full extent along the Z axis before placement. Must be finite and positive.
	 *
	 * @defaultValue `1`
	 */
	readonly depth?: number;
}

/**
 * Dimensions and placement of a horizontal rectangle on the XZ plane.
 */
export interface PlaneOptions extends TransformOptions {
	/**
	 * Full extent along the X axis before placement. Must be finite and positive.
	 *
	 * @defaultValue `1`
	 */
	readonly width?: number;

	/**
	 * Full extent along the Z axis before placement. Must be finite and positive.
	 *
	 * @defaultValue `1`
	 */
	readonly depth?: number;
}

/**
 * Dimensions and placement of a vertical rectangle on the XY plane.
 */
export interface QuadOptions extends TransformOptions {
	/**
	 * Full extent along the X axis before placement. Must be finite and positive.
	 *
	 * @defaultValue `1`
	 */
	readonly width?: number;

	/**
	 * Full extent along the Y axis before placement. Must be finite and positive.
	 *
	 * @defaultValue `1`
	 */
	readonly height?: number;
}

/**
 * Radius and angular subdivisions shared by shapes with a circular cross section.
 */
export interface RadialOptions extends TransformOptions {
	/**
	 * Positive radius in local units. For a torus, this measures the distance
	 * from the origin to the center of the tube.
	 *
	 * @defaultValue `0.5`
	 */
	readonly radius?: number;

	/**
	 * Number of subdivisions around the Y axis. Use at least three whole
	 * segments. Higher counts make the outline smoother at the cost of more vertices.
	 *
	 * @defaultValue `32`
	 */
	readonly segments?: number;
}

/**
 * Tessellation and placement of a sphere with poles on the Y axis.
 */
export interface SphereOptions extends RadialOptions {
	/**
	 * Latitude bands from the bottom pole to the top pole. The minimum of
	 * two bands places a single ring at the equator.
	 *
	 * @defaultValue `16`
	 */
	readonly rings?: number;
}

/**
 * Dimensions and placement for a cylinder or cone with its axis along Y.
 */
export interface CylinderOptions extends RadialOptions {
	/**
	 * Positive distance between the bottom and top along Y. A capsule uses
	 * this distance for the straight section between the caps.
	 *
	 * @defaultValue `1`
	 */
	readonly height?: number;
}

/**
 * Dimensions of a cylinder joined to two hemispherical caps.
 * The total length along Y is `height + 2 * radius` before scaling.
 */
export interface CapsuleOptions extends CylinderOptions {
	/**
	 * Number of latitude bands on each hemisphere. Must be a positive integer.
	 *
	 * @defaultValue `8`
	 */
	readonly rings?: number;
}

/**
 * Dimensions and placement for a tube that forms a closed ring around Y.
 * The ring and tube have independent subdivision counts.
 */
export interface TorusOptions extends RadialOptions {
	/**
	 * Radius of the tube's circular cross section. It must be positive and smaller
	 * than the ring radius so the inner surface stays clear of the Y axis.
	 *
	 * @defaultValue One quarter of the ring radius.
	 */
	readonly tubeRadius?: number;

	/**
	 * Number of subdivisions around the tube's cross section. Must be an integer
	 * of at least three.
	 *
	 * @defaultValue `12`
	 */
	readonly tubeSegments?: number;
}

/**
 * Identifies the data carried by a {@link GeometrySource}.
 * Loaders use `kind` to distinguish custom vertex data, primitive dimensions
 * and transforms that refer to a separate geometry dependency.
 */
export const GeometryKind = {
	Custom: 0,
	Box: 1,
	Plane: 2,
	Quad: 3,
	Sphere: 4,
	Cylinder: 5,
	Cone: 6,
	Capsule: 7,
	Torus: 8,
	Transform: 9
} as const;

/**
 * Numeric discriminant accepted by the geometry loader.
 */
export type GeometryKind = (typeof GeometryKind)[keyof typeof GeometryKind];

/**
 * Input retained by a geometry descriptor until an asset manager loads it.
 *
 * @remarks
 * Primitive variants contain dimensions and subdivision counts with defaults
 * already applied. A custom source holds the supplied buffers. A transformed
 * source stores only the matrix, with the original shape in {@link GeometryInputs}.
 */
export type GeometrySource =
	| { kind: typeof GeometryKind.Custom; vertices: GeometryData }
	| { kind: typeof GeometryKind.Box; width: number; height: number; depth: number }
	| { kind: typeof GeometryKind.Plane; width: number; depth: number }
	| { kind: typeof GeometryKind.Quad; width: number; height: number }
	| { kind: typeof GeometryKind.Sphere; radius: number; segments: number; rings: number }
	| {
			kind: typeof GeometryKind.Cylinder | typeof GeometryKind.Cone;
			radius: number;
			height: number;
			segments: number;
	  }
	| {
			kind: typeof GeometryKind.Capsule;
			radius: number;
			height: number;
			segments: number;
			rings: number;
	  }
	| {
			kind: typeof GeometryKind.Torus;
			radius: number;
			segments: number;
			tubeRadius: number;
			tubeSegments: number;
	  }
	| { kind: typeof GeometryKind.Transform; matrix: Matrix4 };

/**
 * Dependencies used to resolve a geometry before its vertices are available.
 */
export type GeometryInputs = {
	/**
	 * Original shape for a transformed descriptor. Successive placements compose
	 * into one matrix and keep this reference to the original geometry.
	 */
	readonly source?: GeometryDescriptor;
};

/**
 * Identifies both generated and custom geometry in an asset manager.
 * Install {@link registerGeometryLoader} for standalone geometry or
 * {@link registerGraphicsLoaders} for complete meshes.
 */
export const GeometryType = assetType<GeometrySource, GeometryInputs>(
	'@dark-star/graphics/geometry'
);

/**
 * An immutable shape declaration that can be shared across mesh parts.
 *
 * @remarks
 * Each placement returns a new descriptor. Adding it to a mesh preserves the
 * original shape as a shared dependency and stores the placement on that part.
 * Loading it directly produces geometry with the placement applied to its vertices.
 */
export interface GeometryDescriptor
	extends AssetDescriptor<GeometrySource, GeometryInputs>, Transformable<GeometryDescriptor> {}

/**
 * @internal
 *
 * Creates a reusable base descriptor before applying optional placement.
 *
 * @param source - Validated dimensions or a snapshot of custom buffer references.
 * @param options - Initial scale, rotation and translation.
 * @returns The base shape or a descriptor that places it in mesh space.
 */
const describe = (source: GeometrySource, options: TransformOptions): GeometryDescriptor => {
	const transform = placement(options);
	const base: GeometryDescriptor = transformable(GeometryType(source), (next) =>
		transformed(base, next)
	);

	return transform === IDENTITY_MATRIX ? base : transformed(base, transform);
};

/**
 * @internal
 *
 * Combines successive placements into one matrix. Keeping the original source
 * as the only dependency avoids allocating intermediate vertex buffers on load.
 *
 * @param source - Geometry before any placement has been applied.
 * @param matrix - Combined transform from the source into the desired local space.
 * @returns A descriptor that can be transformed again without mutating its source.
 */
const transformed = (source: GeometryDescriptor, matrix: Matrix4): GeometryDescriptor => {
	const asset = GeometryType({ kind: GeometryKind.Transform, matrix }, { source });

	return transformable(asset, (next) => transformed(source, multiply(next, matrix)));
};

/**
 * @internal
 *
 * Validates a length before storing it in a primitive descriptor.
 *
 * @param value - Proposed dimension in local units.
 * @returns The dimension when it is positive and finite.
 */
const dimension = (value: number): number => {
	assert(Number.isFinite(value) && value > 0, 'Geometry dimensions must be finite and positive');

	return value;
};

/**
 * @internal
 *
 * Checks a subdivision count before the loader uses it to size typed arrays.
 *
 * @param value - Requested number of bands or circular subdivisions.
 * @param min - Smallest count that produces the required surface topology.
 * @returns The validated integer count.
 */
const segments = (value: number, min = MIN_RADIAL_SEGMENTS): number => {
	assert(Number.isSafeInteger(value) && value >= min, `Expected at least ${min} whole segments`);

	return value;
};

/**
 * Declares a shape using application-provided vertex and index buffers.
 *
 * @remarks
 * The descriptor takes a snapshot of the buffer references. Loading validates
 * the attribute lengths, finite values and triangle indices and computes bounds.
 * The original typed arrays are shared, so treat them as read-only after declaration.
 *
 * @param data - Tightly packed positions and optional attributes and triangle indices.
 * @returns A descriptor that can be placed in a mesh or loaded on its own.
 *
 * @example
 * ```ts
 * import { geometry } from '@dark-star/graphics';
 *
 * const triangle = geometry({
 * 	positions: Float32Array.of(-1, 0, 0, 1, 0, 0, 0, 1, 0),
 * 	uvs: Float32Array.of(0, 1, 1, 1, 0.5, 0)
 * });
 * ```
 */
export const geometry = (data: GeometryData): GeometryDescriptor => {
	return describe({ kind: GeometryKind.Custom, vertices: Object.freeze({ ...data }) }, {});
};

/**
 * Declares a box with six flat faces centered on the local origin.
 *
 * @remarks
 * Each face has independent vertices, a constant normal and a full set of UVs.
 * The loader generates 24 vertices and 12 triangles, preserving sharp edges.
 *
 * @param options - Positive width, height and depth, plus optional placement.
 * @returns A box descriptor with unit dimensions by default.
 */
export const box = (options: BoxOptions = {}): GeometryDescriptor => {
	const {
		width = DEFAULT_DIMENSION,
		height = DEFAULT_DIMENSION,
		depth = DEFAULT_DIMENSION
	} = options;

	return describe(
		{
			kind: GeometryKind.Box,
			width: dimension(width),
			height: dimension(height),
			depth: dimension(depth)
		},
		options
	);
};

/**
 * Declares a horizontal rectangle facing +Y.
 *
 * @remarks
 * The surface spans X and Z and consists of two triangles. Use {@link quad}
 * for an upright surface with its front facing +Z.
 *
 * @param options - Width along X, depth along Z and optional placement.
 * @returns A plane descriptor centered on the origin before placement.
 */
export const plane = (options: PlaneOptions = {}): GeometryDescriptor => {
	return describe(
		{
			kind: GeometryKind.Plane,
			width: dimension(options.width ?? DEFAULT_DIMENSION),
			depth: dimension(options.depth ?? DEFAULT_DIMENSION)
		},
		options
	);
};

/**
 * Declares a vertical rectangle facing +Z.
 *
 * @remarks
 * Four vertices cover the full UV range. Use {@link plane} for a horizontal
 * surface with its front facing up.
 *
 * @param options - Width along X, height along Y and optional placement.
 * @returns A quad descriptor containing two triangles when loaded.
 */
export const quad = (options: QuadOptions = {}): GeometryDescriptor => {
	return describe(
		{
			kind: GeometryKind.Quad,
			width: dimension(options.width ?? DEFAULT_DIMENSION),
			height: dimension(options.height ?? DEFAULT_DIMENSION)
		},
		options
	);
};

/**
 * @internal
 *
 * Applies the shared circular defaults before validating shape-specific options.
 *
 * @param options - Optional radius and subdivision count for the shape.
 * @returns A positive radius and at least three angular segments.
 */
const radial = (options: RadialOptions) => {
	return {
		radius: dimension(options.radius ?? DEFAULT_RADIUS),
		segments: segments(options.segments ?? DEFAULT_RADIAL_SEGMENTS)
	};
};

/**
 * Declares a sphere with smooth normals and a UV seam along +X.
 *
 * @remarks
 * The loader duplicates the seam vertices so U can run from zero to one.
 * Each pole closes with one triangle per segment.
 *
 * @param options - Radius, angular segments, latitude bands and optional placement.
 * @returns A sphere descriptor centered on the origin before placement.
 */
export const sphere = (options: SphereOptions = {}): GeometryDescriptor => {
	return describe(
		{
			kind: GeometryKind.Sphere,
			...radial(options),
			rings: segments(options.rings ?? DEFAULT_SPHERE_RINGS, MIN_SPHERE_RINGS)
		},
		options
	);
};

/**
 * Declares a closed cylinder with its axis along Y.
 *
 * @remarks
 * The flat end caps have their own vertices so the side normals can vary
 * smoothly around the cylinder while the rims remain sharp.
 *
 * @param options - Radius, full height, angular segments and optional placement.
 * @returns A cylinder descriptor with the caps equally spaced from the origin.
 */
export const cylinder = (options: CylinderOptions = {}): GeometryDescriptor => {
	return describe(
		{
			kind: GeometryKind.Cylinder,
			...radial(options),
			height: dimension(options.height ?? DEFAULT_DIMENSION)
		},
		options
	);
};

/**
 * Declares a cone with a flat base and a tip pointing along +Y.
 *
 * @remarks
 * The base lies half the height below the origin and the tip lies half the
 * height above it. The side normals follow the slope of the cone.
 *
 * @param options - Base radius, full height, angular segments and optional placement.
 * @returns A closed cone descriptor.
 */
export const cone = (options: CylinderOptions = {}): GeometryDescriptor => {
	return describe(
		{
			kind: GeometryKind.Cone,
			...radial(options),
			height: dimension(options.height ?? DEFAULT_DIMENSION)
		},
		options
	);
};

/**
 * Declares a capsule with a straight section and two hemispheres along Y.
 *
 * @remarks
 * The height measures the distance between the centers of the hemispheres.
 * For a total length of three units and a radius of 0.5, set the height to two.
 *
 * @param options - Straight height, radius, subdivisions and optional placement.
 * @returns A capsule descriptor with the origin midway between the caps.
 */
export const capsule = (options: CapsuleOptions = {}): GeometryDescriptor => {
	return describe(
		{
			kind: GeometryKind.Capsule,
			...radial(options),
			height: dimension(options.height ?? DEFAULT_DIMENSION),
			rings: segments(options.rings ?? DEFAULT_CAPSULE_RINGS, MIN_CAPSULE_RINGS)
		},
		options
	);
};

/**
 * Declares a ring centered on the origin around the Y axis.
 *
 * @remarks
 * The inner radius is `radius - tubeRadius` and the outer radius is
 * `radius + tubeRadius`. Increase `segments` to smooth the ring or
 * `tubeSegments` to smooth its circular cross section.
 *
 * @param options - Ring radius, tube radius, subdivisions and optional placement.
 * @returns A closed torus descriptor.
 * @throws If the tube radius reaches or exceeds the ring radius.
 */
export const torus = (options: TorusOptions = {}): GeometryDescriptor => {
	const circle = radial(options);
	const tubeRadius = dimension(options.tubeRadius ?? circle.radius * DEFAULT_TUBE_RADIUS_RATIO);

	assert(tubeRadius < circle.radius, 'Tube radius must be smaller than the torus radius');

	return describe(
		{
			kind: GeometryKind.Torus,
			...circle,
			tubeRadius,
			tubeSegments: segments(options.tubeSegments ?? DEFAULT_TUBE_SEGMENTS)
		},
		options
	);
};
