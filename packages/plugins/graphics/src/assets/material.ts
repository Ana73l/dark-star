import { assetType, isAssetDescriptor, type AssetIds } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

import { TextureType, type TextureDescriptor } from './files';

const RGB24_MAX = 0xff_ffff;
const DEFAULT_BASE_COLOR = RGB24_MAX;
const CHANNEL_MAX = 0xff;
const RED_SHIFT = 16;
const GREEN_SHIFT = 8;

/**
 * @internal
 *
 * The sRGB transfer curve is linear near black and follows a power curve
 * above the cutoff. The offset and scale keep white at unit intensity.
 */
const SRGB_LINEAR_CUTOFF = 0.04045;
const SRGB_LINEAR_SCALE = 12.92;
const SRGB_OFFSET = 0.055;
const SRGB_SCALE = 1 + SRGB_OFFSET;
const SRGB_EXPONENT = 2.4;

/**
 * Linear red, green and blue channels in the range [0, 1].
 * Use this tuple when a color is already in linear space.
 */
export type Color3 = readonly [number, number, number];

/**
 * Linear red, green, blue and opacity channels in the range [0, 1].
 * An alpha of zero is fully transparent and one is fully opaque.
 */
export type Color4 = readonly [number, number, number, number];

/**
 * A packed sRGB integer (`0xRRGGBB`) or a linear {@link Color3} or {@link Color4} tuple.
 *
 * @remarks
 * The material loader converts packed colors to linear space once. A color
 * without an alpha channel has an opacity of one.
 */
export type Color = number | Color3 | Color4;

/**
 * Surface properties shared by {@link material} and {@link unlit}.
 * An unlit surface uses only these properties and ignores scene lighting.
 */
export interface UnlitOptions {
	/**
	 * Base color multiplied by the base color texture and any vertex colors.
	 * White leaves both inputs unchanged.
	 *
	 * @defaultValue `0xffffff`
	 */
	readonly color?: Color;

	/**
	 * Optional image multiplied by the base color. The asset manager resolves
	 * this dependency before publishing the material.
	 */
	readonly baseColorTexture?: TextureDescriptor;

	/**
	 * Whether to draw both sides of each triangle. Useful for thin surfaces
	 * such as leaves and signs.
	 *
	 * @defaultValue `false`
	 */
	readonly doubleSided?: boolean;
}

/**
 * Parameters for a lit surface using the metallic-roughness model.
 *
 * @remarks
 * Constant factors apply to the entire surface. Use texture slots to vary
 * the corresponding properties across the mesh. Each referenced image
 * requires a registered {@link TextureType} loader.
 */
export interface MaterialOptions extends UnlitOptions {
	/**
	 * Fraction of metallic response, from 0 for a dielectric to 1 for a metal.
	 *
	 * @defaultValue `0`
	 */
	readonly metallic?: number;

	/**
	 * Surface roughness, from 0 for sharp reflections to 1 for a rough finish.
	 *
	 * @defaultValue `1`
	 */
	readonly roughness?: number;

	/**
	 * RGB contribution from the surface itself. A packed value uses sRGB
	 * and a three-channel tuple uses linear RGB.
	 *
	 * @defaultValue `0x000000`
	 */
	readonly emissive?: number | Color3;

	/**
	 * Image that varies the metallic and roughness factors across the surface.
	 */
	readonly metallicRoughnessTexture?: TextureDescriptor;

	/**
	 * Tangent-space normals for fine surface detail without additional triangles.
	 */
	readonly normalTexture?: TextureDescriptor;

	/**
	 * Image that attenuates indirect lighting in recesses of the surface.
	 */
	readonly occlusionTexture?: TextureDescriptor;

	/**
	 * Image multiplied by the emissive color. Supply a nonzero emissive factor
	 * to make the texture visible.
	 */
	readonly emissiveTexture?: TextureDescriptor;
}

/**
 * Texture slots supplied as dependencies of a {@link MaterialDescriptor}.
 * The manager preserves the slot names when replacing descriptors with IDs.
 */
export type MaterialTextures = {
	[K in keyof MaterialOptions & `${string}Texture`]?: TextureDescriptor;
};

/**
 * @internal
 *
 * Material properties that contribute image dependencies to the asset graph.
 */
const TEXTURE_SLOTS: readonly (keyof MaterialTextures)[] = [
	'baseColorTexture',
	'metallicRoughnessTexture',
	'normalTexture',
	'occlusionTexture',
	'emissiveTexture'
];

/**
 * Validated values stored in a material descriptor before loading.
 * Texture references live separately in {@link MaterialTextures}.
 */
export type MaterialSource = {
	/**
	 * Base color in the packed or linear representation supplied at declaration time.
	 */
	readonly color: Color;

	/**
	 * Emissive RGB factor. Unlit surfaces store black.
	 */
	readonly emissive: number | Color3;

	/**
	 * Metallic factor in the range [0, 1]. Unlit surfaces store zero.
	 */
	readonly metallic: number;

	/**
	 * Roughness factor in the range [0, 1]. Unlit surfaces store one.
	 */
	readonly roughness: number;

	/**
	 * Whether the renderer should draw the back faces of triangles.
	 */
	readonly doubleSided: boolean;

	/**
	 * Whether to use the base color independently of scene lighting.
	 */
	readonly unlit: boolean;
};

/**
 * Identifies lit and unlit surfaces in an asset manager.
 * {@link registerGraphicsLoaders} installs {@link loadMaterial} for this type.
 */
export const MaterialType = assetType<MaterialSource, MaterialTextures>(
	'@dark-star/graphics/material'
);

/**
 * An immutable description of a surface and its referenced images.
 * Reuse a descriptor to share one loaded material across multiple mesh parts.
 */
export type MaterialDescriptor = ReturnType<typeof MaterialType>;

/**
 * A surface with linear color factors and resolved texture IDs.
 *
 * @remarks
 * Look up each texture ID in the image store belonging to the manager that
 * loaded the material. Unused texture slots are absent.
 */
export interface MaterialAsset
	extends Omit<MaterialSource, 'color' | 'emissive'>, Readonly<AssetIds<MaterialTextures>> {
	/**
	 * Linear RGBA base color, including an explicit opacity channel.
	 */
	readonly color: Color4;

	/**
	 * Linear RGB contribution from the emissive surface.
	 */
	readonly emissive: Color3;
}

/**
 * @internal
 *
 * Checks a normalized material channel before storing it in a descriptor.
 *
 * @param value - Color channel, opacity, roughness or metallic factor.
 * @returns The original value when finite and within [0, 1].
 */
const unit = (value: number): number => {
	assert(value >= 0 && value <= 1 && Number.isFinite(value), 'Expected a number between 0 and 1');

	return value;
};

/**
 * @internal
 *
 * Preserves the three-channel representation required for emissive factors.
 *
 * @param value - A packed sRGB integer or a linear RGB tuple.
 * @returns The packed value or a frozen copy of the input tuple.
 */
function color(value: number | Color3): number | Color3;

/**
 * @internal
 *
 * Accepts a base color with optional opacity.
 *
 * @param value - A packed sRGB integer or linear RGB or RGBA channels.
 * @returns A validated snapshot of the color.
 */
function color(value: Color): Color;

/**
 * @internal
 *
 * Validates the packed range or individual channels before taking a snapshot.
 * Copying tuples prevents later edits from changing an existing descriptor.
 *
 * @param value - Color supplied by the material author.
 * @returns A color ready to store in the descriptor.
 */
function color(value: Color): Color {
	if (typeof value === 'number') {
		assert(
			Number.isInteger(value) && value >= 0 && value <= RGB24_MAX,
			'Expected a 24-bit sRGB color'
		);

		return value;
	}

	assert(
		Array.isArray(value) && (value.length === 3 || value.length === 4),
		'Expected RGB or RGBA'
	);

	return Object.freeze(
		value.length === 3
			? ([unit(value[0]), unit(value[1]), unit(value[2])] as const)
			: ([unit(value[0]), unit(value[1]), unit(value[2]), unit(value[3])] as const)
	);
}

/**
 * @internal
 *
 * Decodes one sRGB channel using the linear portion of the transfer function
 * near black and the power curve for brighter values.
 *
 * @param byte - Unsigned eight-bit channel extracted from the packed color.
 * @returns A linear intensity in the range [0, 1].
 */
const linear = (byte: number): number => {
	const c = byte / CHANNEL_MAX;

	return c <= SRGB_LINEAR_CUTOFF
		? c / SRGB_LINEAR_SCALE
		: ((c + SRGB_OFFSET) / SRGB_SCALE) ** SRGB_EXPONENT;
};

/**
 * @internal
 *
 * Expands packed or three-channel colors to the renderer's linear RGBA format.
 *
 * @param value - Validated descriptor color.
 * @returns Four linear channels with opacity defaulting to one.
 */
const rgba = (value: Color): Color4 => {
	if (typeof value === 'number') {
		return Object.freeze([
			linear(value >> RED_SHIFT),
			linear((value >> GREEN_SHIFT) & CHANNEL_MAX),
			linear(value & CHANNEL_MAX),
			1
		]);
	}

	return value.length === 4 ? value : Object.freeze([...value, 1]);
};

/** Validate a packed sRGB or linear tuple color and return immutable linear RGBA channels. */
export const linearColor = (value: Color): Color4 => rgba(color(value));

/**
 * Resolves a material into linear surface parameters and manager-local image IDs.
 *
 * @remarks
 * The manager loads the images first. This loader converts packed sRGB channels
 * once and preserves the values of linear tuples, including base color opacity.
 *
 * @param surface - Validated shading parameters from the material descriptor.
 * @param textures - IDs of the loaded images, keyed by texture slot.
 * @returns An immutable surface ready for lookup in {@link GraphicsStores.materials}.
 */
export const loadMaterial = (
	surface: MaterialSource,
	textures: AssetIds<MaterialTextures>
): MaterialAsset => {
	const [r, g, b] = rgba(surface.emissive);

	return Object.freeze({
		...surface,
		...textures,
		color: rgba(surface.color),
		emissive: Object.freeze([r, g, b] as const)
	});
};

/**
 * @internal
 *
 * Applies defaults and separates texture dependencies from scalar surface data.
 * Unlit surfaces retain only the base color texture.
 *
 * @param options - Surface parameters supplied by the caller.
 * @param unlit - Whether the surface ignores scene lighting.
 * @returns A material descriptor with validated values and dependency slots.
 */
const describe = (options: MaterialOptions, unlit: boolean): MaterialDescriptor => {
	const { doubleSided = false } = options;
	const emissive = unlit ? 0 : (options.emissive ?? 0);

	assert(typeof doubleSided === 'boolean', 'Expected a boolean for doubleSided');
	assert(
		typeof emissive === 'number' || emissive.length === 3,
		'Expected RGB for emissive color'
	);

	const inputs: MaterialTextures = {};

	for (const slot of TEXTURE_SLOTS) {
		const image = options[slot];

		if (image === undefined || (unlit && slot !== 'baseColorTexture')) {
			continue;
		}

		assert(
			isAssetDescriptor(image) && image.type === TextureType.type,
			'Expected a texture descriptor'
		);

		inputs[slot] = image;
	}

	return MaterialType(
		{
			color: color(options.color ?? DEFAULT_BASE_COLOR),
			emissive: color(emissive),
			metallic: unlit ? 0 : unit(options.metallic ?? 0),
			roughness: unlit ? 1 : unit(options.roughness ?? 1),
			doubleSided,
			unlit
		},
		inputs
	);
};

/**
 * Declares a lit surface with metallic and roughness factors.
 *
 * @remarks
 * The descriptor can be reused across parts and registered with multiple
 * asset managers. Each manager loads the referenced images before the surface.
 *
 * @param options - Surface colors, texture slots, shading factors and face visibility.
 * @returns A reusable material descriptor that can be passed to {@link mesh}.
 * @throws If a channel or factor is out of range, or a texture slot has the wrong type.
 *
 * @example
 * ```ts
 * import { material, texture } from '@dark-star/graphics';
 *
 * const brass = material({
 * 	color: 0xcda45a,
 * 	metallic: 1,
 * 	roughness: 0.3,
 * 	normalTexture: texture('/textures/scratches.png')
 * });
 * ```
 */
export const material = (options: MaterialOptions = {}): MaterialDescriptor => {
	return describe(options, false);
};

/**
 * Declares a surface whose base color is independent of scene lighting.
 *
 * @remarks
 * Use an unlit material for indicators, markers or textured signs. A base
 * color texture still contributes to the final color and must be loaded first.
 *
 * @param options - Base color, optional image and face visibility.
 * @returns A reusable material descriptor with unlit shading enabled.
 * @throws If the base color is invalid or the image is not a texture descriptor.
 */
export const unlit = (options: UnlitOptions = {}): MaterialDescriptor => {
	return describe(options, true);
};

/**
 * White, fully rough, nonmetallic surface shared by parts with no explicit material.
 *
 * @remarks
 * Both {@link mesh} and {@link MeshBuilder} reuse this descriptor, so all
 * default surfaces in a manager resolve to the same material ID.
 */
export const defaultMaterial = material();
