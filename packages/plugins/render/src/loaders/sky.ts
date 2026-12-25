import type { AssetStore } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';
import { SkyProjection, type SkyTextureAsset } from '@dark-star/graphics';

import type { TextureAsset } from '../model';

const CUBE_FACES = 6;

/**
 * @internal
 *
 * Decoded sky images in GPU layer order. The texture dependencies own the
 * bitmaps. Unloading the sky releases its GPU storage without closing images
 * that may still be in use by other assets.
 */
export interface SkyImage {
	readonly cube: boolean;
	readonly images: readonly ImageBitmap[];
	released: boolean;
}

/** Validate all faces together before either backend allocates GPU storage. */
export const resolveSky = (
	projection: SkyProjection,
	ids: SkyTextureAsset['images'],
	textures: AssetStore<TextureAsset>
): SkyImage => {
	const cube = projection === SkyProjection.Cubemap;
	assert(ids.length === (cube ? CUBE_FACES : 1), 'Invalid sky image count');

	const images = ids.map((id) => {
		const image = textures.get(id)?.image;
		assert(image && !('levels' in image), 'Skies require decoded bitmap images');

		return image;
	});

	const { width, height } = images[0];
	if (cube) {
		assert(
			images.every((face) => face.width === width && face.height === width),
			'Cubemap faces must be equally sized squares'
		);
	} else {
		assert(width === height * 2, 'A panorama requires a 2:1 image');
	}

	return { cube, images, released: false };
};
