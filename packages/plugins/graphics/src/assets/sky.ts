import { assetType, isAssetDescriptor, type AssetIds } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

import { texture, TextureType, type TextureDescriptor } from './files';

/** How a direction in the sky maps to the source images. */
export const SkyProjection = {
	/** Longitude and latitude on a single 2:1 image. */
	Panorama: 0,
	/** Six square faces in positive and negative X, Y, Z order. */
	Cubemap: 1
} as const;

export type SkyProjection = (typeof SkyProjection)[keyof typeof SkyProjection];

type ImageSource = string | TextureDescriptor;

/**
 * Six equally sized square images. Each name identifies the world direction
 * at the center of the face before applying the sky's rotation.
 *
 * @remarks
 * Use the native cube texture layout. The four side faces have +Y at the top.
 * The top face has −Z at the top and the bottom face has +Z at the top.
 */
export interface CubemapFaces {
	readonly positiveX: ImageSource;
	readonly negativeX: ImageSource;
	readonly positiveY: ImageSource;
	readonly negativeY: ImageSource;
	readonly positiveZ: ImageSource;
	readonly negativeZ: ImageSource;
}

/** Images retained by the asset manager for the lifetime of a sky texture. */
export type SkyTextureInputs = { readonly images: readonly TextureDescriptor[] };

/** The native renderer uses the projection to select a 2D or cube texture. */
export const SkyTextureType = assetType<{ projection: SkyProjection }, SkyTextureInputs>(
	'@dark-star/graphics/sky-texture'
);

/** Register this descriptor and assign the resulting asset ID to {@link Skybox3}. */
export type SkyTextureDescriptor = ReturnType<typeof SkyTextureType>;

/** A sky projection and its ordered image IDs within one asset manager. */
export type SkyTextureAsset = SkyTextureDescriptor['data'] & AssetIds<SkyTextureInputs>;

/** Resolves the image references without requiring a graphics device. */
export const loadSkyTexture = (
	source: SkyTextureDescriptor['data'],
	inputs: AssetIds<SkyTextureInputs>
): SkyTextureAsset => Object.freeze({ ...source, images: inputs.images });

const resolveImage = (image: ImageSource): TextureDescriptor => {
	if (typeof image === 'string') {
		return texture(image);
	}

	assert(isAssetDescriptor(image) && image.type === TextureType.type, 'Expected a sky texture');

	return image;
};

/**
 * Declares a full 360° equirectangular sky from a single image.
 *
 * @remarks
 * The center faces −Z, the right quarter faces +X and the top points toward
 * +Y. The left and right edges meet behind the camera at +Z. Supply a 2:1
 * image with matching edges. The native renderer checks its size on load.
 *
 * @param image - Image URL or a reusable {@link texture} descriptor.
 * @returns A descriptor that performs no I/O until the asset manager loads it.
 */
export const panorama = (image: ImageSource): SkyTextureDescriptor =>
	SkyTextureType({ projection: SkyProjection.Panorama }, { images: [resolveImage(image)] });

/**
 * Declares a directional texture from six square images.
 *
 * @remarks
 * Supply all six faces using the same resolution. The asset manager loads
 * them as dependencies, so faces shared by descriptor reuse the same decoded
 * image. The native renderer checks the dimensions before uploading the cube.
 *
 * @param faces - One URL or {@link texture} descriptor per direction.
 * @returns A descriptor suitable for a {@link Skybox3} entity.
 */
export const cubemap = (faces: CubemapFaces): SkyTextureDescriptor => {
	const { positiveX, negativeX, positiveY, negativeY, positiveZ, negativeZ } = faces;
	const images = [positiveX, negativeX, positiveY, negativeY, positiveZ, negativeZ].map(
		resolveImage
	);

	return SkyTextureType({ projection: SkyProjection.Cubemap }, { images });
};
