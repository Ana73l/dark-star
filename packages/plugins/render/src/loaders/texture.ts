import { assert } from '@dark-star/ecs';

import { TextureFilter, TextureWrap, type TextureAsset } from '../model';

import { readDds } from './gltf/dds';

/** @internal Reject HTTP failures before passing their bodies to a decoder. */
export const fetchFile = async (url: URL): Promise<Response> => {
	const response = await fetch(url);
	assert(response.ok, 'Could not load ' + url.href + ' (' + response.status + ')');

	return response;
};

/** @internal Leave color space conversion to the texture slot and preserve straight alpha. */
export const decodeBitmap = (blob: Blob): Promise<ImageBitmap> =>
	createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });

/**
 * @internal
 *
 * Decodes a standalone texture once for all materials referencing the descriptor.
 * GPU storage selects linear or sRGB sampling separately for each material slot.
 *
 * @param url - Absolute location resolved by the owning asset manager.
 * @param blockTextures - Whether the device can sample BC-compressed DDS blocks.
 */
export const loadTexture = async (url: URL, blockTextures: boolean): Promise<TextureAsset> => {
	const compressed = url.pathname.toLowerCase().endsWith('.dds');
	assert(
		!compressed || blockTextures,
		'A GPU with BC texture support is required for this DDS texture'
	);

	const response = await fetchFile(url);
	const image = compressed
		? readDds(new Uint8Array(await response.arrayBuffer()))
		: await decodeBitmap(await response.blob());

	return {
		image,
		wrapS: TextureWrap.Repeat,
		wrapT: TextureWrap.Repeat,
		minFilter: TextureFilter.LinearMipmapLinear,
		magFilter: TextureFilter.Linear
	};
};

/** @internal The asset manager releases the image after the last dependent material unloads. */
export const disposeTexture = ({ image }: TextureAsset): void => {
	if ('close' in image) {
		image.close();
	}
};
