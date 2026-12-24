import { assetType, type AssetDescriptor, type AssetId } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

import type { ModelDescriptor } from './files';
import type { SpriteDescriptor } from './sprite';

/**
 * An asset and the named clips that belong to it.
 *
 * @remarks
 * Register the group with the asset manager to obtain an asset ID and one
 * clip ID per key. A clip keeps its base asset loaded while the clip is in use.
 * Reuse the group to share the same IDs within a world.
 *
 * @typeParam TAsset - Base sprite or imported model descriptor.
 * @typeParam TNames - Authored keys preserved by registration and preload.
 * @typeParam TClip - Descriptor produced for each named clip.
 */
export type ClipGroup<TAsset, TNames, TClip> = {
	/** Assign the resulting ID to `Sprite2.asset` or `Mesh.asset`. */
	readonly asset: TAsset;

	/** Assign one of the resulting IDs to `Animation.clip`. */
	readonly clips: { readonly [K in keyof TNames]: TClip };
};

/** Consecutive frames on one row of a uniform sprite sheet. */
export interface SpriteClipOptions {
	/** Zero-based row counted from the top of the image. */
	readonly row: number;

	/** First column counted from the left. Defaults to zero. */
	readonly column?: number;

	/** Number of consecutive frames to play, including the first. */
	readonly frames: number;

	/** Positive number of frames per simulation second at normal speed. */
	readonly fps: number;
}

/** Pixel coordinates of the first frame and horizontal stride including the gutter. */
export interface SpriteClipSource {
	/** Left edge of the first frame in pixels, including the sheet margin. */
	readonly x: number;

	/** Top edge of the strip in pixels, including the sheet margin. */
	readonly y: number;

	/** Horizontal distance in pixels between the origins of adjacent frames. */
	readonly stride: number;

	/** Number of frames to sample from this row. */
	readonly frames: number;

	/** Authored frame rate before the entity's speed multiplier. */
	readonly fps: number;
}

/** Selects an animation by its case-sensitive name in the source glTF file. */
export interface ModelClipSource {
	/** Value of the glTF animation's `name` field, independent of the gameplay key. */
	readonly name: string;
}

/** Clip descriptor whose base sprite supplies the texture, dimensions and pivot. */
export const SpriteClipType = assetType<SpriteClipSource, { asset: SpriteDescriptor }>(
	'@dark-star/graphics/sprite-clip'
);

/** Clip descriptor whose base model owns the decoded animation tracks. */
export const ModelClipType = assetType<ModelClipSource, { asset: ModelDescriptor }>(
	'@dark-star/graphics/model-clip'
);

/** Sheet coordinates and base sprite ID for standalone graphics loaders. */
export type SpriteClipAsset = SpriteClipSource & { readonly asset: AssetId };

/** Imported track name and base model ID for standalone graphics loaders. */
export type ModelClipAsset = ModelClipSource & { readonly asset: AssetId };

/** @internal Preserve the author's keys as a nested registration group. */
export const clipGroup = <
	TAsset extends AssetDescriptor,
	TNames extends object,
	TClip extends AssetDescriptor
>(
	asset: TAsset,
	names: TNames,
	describe: (value: TNames[keyof TNames]) => TClip
): ClipGroup<TAsset, TNames, TClip> => {
	const entries = Object.keys(names).map((key) => {
		assert(key.trim().length > 0, 'Expected a non-empty clip key');

		return [key, describe(names[key as keyof TNames])];
	});

	return Object.freeze({
		asset,
		clips: Object.freeze(Object.fromEntries(entries))
	});
};
