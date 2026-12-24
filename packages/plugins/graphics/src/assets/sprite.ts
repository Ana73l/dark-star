import { assetType, isAssetDescriptor, type AssetIds } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

import { clipGroup, SpriteClipType, type ClipGroup, type SpriteClipOptions } from './clips';
import { texture, TextureType, type TextureDescriptor } from './files';

/** A rectangle of whole pixels measured from the top left of a texture. */
export interface SpriteRegion {
	/** Column of the first pixel, starting at zero. */
	readonly x: number;
	/** Row of the first pixel, starting at zero. */
	readonly y: number;
	/** Number of pixel columns in the frame. */
	readonly width: number;
	/** Number of pixel rows in the frame. */
	readonly height: number;
}

/** Placement of the image relative to the entity's 2D transform. */
export interface SpriteOptions {
	/** Area to draw. Omit to use the whole image. */
	readonly region?: SpriteRegion;
	/**
	 * Point placed at the entity's position, measured in fractions of the frame.
	 * Defaults to its center. Use `{ x: 0.5, y: 1 }` for a character's feet.
	 * Values outside the frame allow rotation around an external point.
	 */
	readonly pivot?: { readonly x: number; readonly y: number };
	/** Number of image pixels per world unit before applying entity scale. Defaults to one. */
	readonly pixelsPerUnit?: number;
}

/** A uniform grid of frames with shared placement defaults. */
export interface SpriteSheetOptions extends Omit<SpriteOptions, 'region'> {
	/** Width of each frame in pixels, excluding gutters. */
	readonly frameWidth: number;
	/** Height of each frame in pixels, excluding gutters. */
	readonly frameHeight: number;
	/** Inset of the first frame from the top and left edges in pixels. Defaults to zero. */
	readonly margin?: number;
	/** Gap between adjacent frames in pixels along both axes. Defaults to zero. */
	readonly spacing?: number;
}

/** A sheet holds a single texture descriptor shared by every requested frame. */
export interface SpriteSheet {
	/**
	 * Selects a frame by zero-based column and row, counting right and down.
	 * Keep the returned descriptor to reuse its asset ID within a world.
	 */
	frame(column: number, row: number): SpriteDescriptor;

	/**
	 * Creates a registration group containing a base sprite and named animation clips.
	 * The top-left cell is the fallback frame. Each clip advances horizontally on
	 * its row and uses the sheet's dimensions, placement, margins and spacing.
	 *
	 * @param names - Map from application keys to frame strips and playback rates.
	 * @returns A group whose asset and clip IDs can be shared by many entities.
	 * @throws If a name is blank, a frame range is invalid or a rate is nonpositive
	 * or nonfinite. The native renderer checks the strip against the image on load.
	 *
	 * @example
	 * ```ts
	 * const knight = sheet.clips({ walk: { row: 1, frames: 8, fps: 12 } });
	 * const ids = await assets.preload({ knight });
	 * ```
	 */
	clips<const T extends Record<string, SpriteClipOptions>>(
		names: T
	): ClipGroup<SpriteDescriptor, T, ReturnType<typeof SpriteClipType>>;
}

/** Placement defaults resolved before the texture is loaded. */
export type SpriteSource = Required<Omit<SpriteOptions, 'region'>> & Pick<SpriteOptions, 'region'>;

/** The asset manager resolves this dependency before loading a sprite. */
export type SpriteInputs = { readonly texture: TextureDescriptor };

/** Asset type for a single image or a rectangular frame of a shared texture. */
export const SpriteType = assetType<SpriteSource, SpriteInputs>('@dark-star/graphics/sprite');

/** Immutable input to the asset manager. Assign the loaded ID to {@link Sprite2}. */
export type SpriteDescriptor = ReturnType<typeof SpriteType>;

/** A sprite with its texture descriptor resolved to an ID in the same asset manager. */
export type SpriteAsset = SpriteSource & AssetIds<SpriteInputs>;

/**
 * Resolves the sprite's texture ID without assuming a specific image decoder.
 * The native renderer checks the region against the decoded image size.
 */
export const loadSprite = (source: SpriteSource, inputs: AssetIds<SpriteInputs>): SpriteAsset =>
	Object.freeze({ ...source, texture: inputs.texture });

const resolveTexture = (image: string | TextureDescriptor): TextureDescriptor => {
	if (typeof image === 'string') {
		return texture(image);
	}

	assert(
		isAssetDescriptor(image) && image.type === TextureType.type,
		'Expected a sprite texture'
	);

	return image;
};

const isPixel = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;

const placement = ({ pivot, pixelsPerUnit = 1 }: SpriteOptions): SpriteSource => {
	const { x, y } = pivot ?? { x: 0.5, y: 0.5 };
	assert(Number.isFinite(x) && Number.isFinite(y), 'Expected a finite sprite pivot');
	assert(Number.isFinite(pixelsPerUnit) && pixelsPerUnit > 0, 'Expected positive pixelsPerUnit');

	return { pivot: Object.freeze({ x, y }), pixelsPerUnit };
};

const validateSize = (width: number, height: number): void => {
	assert(
		isPixel(width) && isPixel(height) && width > 0 && height > 0,
		'Expected positive integer frame dimensions'
	);
};

/**
 * Describes a textured quad for a {@link Sprite2} entity.
 *
 * @remarks
 * Creating the descriptor performs no I/O. Pass an existing {@link texture}
 * descriptor to share an image between sprites, sheets and materials.
 *
 * @example
 * ```ts
 * const sign = sprite('/sign.png', { pixelsPerUnit: 32, pivot: { x: 0.5, y: 1 } });
 * ```
 */
export const sprite = (
	image: string | TextureDescriptor,
	options: SpriteOptions = {}
): SpriteDescriptor => {
	const source = placement(options);
	const inputs = { texture: resolveTexture(image) };
	if (!options.region) {
		return SpriteType(source, inputs);
	}

	const { x, y, width, height } = options.region;
	validateSize(width, height);
	assert(isPixel(x) && isPixel(y), 'Expected nonnegative integer frame coordinates');

	return SpriteType({ ...source, region: Object.freeze({ x, y, width, height }) }, inputs);
};

/**
 * Describes a regular sprite sheet. Frames are created on demand so unused
 * cells cost no asset registrations. Each frame depends on the same image.
 *
 * @example
 * ```ts
 * const characters = spriteSheet('/characters.png', { frameWidth: 32, frameHeight: 48 });
 * const idle = characters.frame(0, 0);
 * const walking = characters.frame(1, 0);
 * ```
 */
export const spriteSheet = (
	image: string | TextureDescriptor,
	options: SpriteSheetOptions
): SpriteSheet => {
	const { frameWidth: width, frameHeight: height, margin = 0, spacing = 0 } = options;
	validateSize(width, height);
	assert(isPixel(margin) && isPixel(spacing), 'Expected nonnegative integer margin and spacing');

	const texture = resolveTexture(image);
	const defaults = placement(options);

	const stride = width + spacing;
	const origin = (column: number, row: number) => {
		assert(isPixel(column) && isPixel(row), 'Expected nonnegative integer column and row');

		const x = margin + column * stride;
		const y = margin + row * (height + spacing);
		assert(isPixel(x) && isPixel(y), 'Sprite frame coordinates exceed the safe integer range');

		return { x, y };
	};

	const frame = (column: number, row: number) => {
		const region = Object.freeze({ ...origin(column, row), width, height });

		return SpriteType({ ...defaults, region }, { texture });
	};

	return Object.freeze({
		frame,
		clips: <const T extends Record<string, SpriteClipOptions>>(names: T) => {
			const asset = frame(0, 0);

			return clipGroup(asset, names, ({ column = 0, row, frames, fps }) => {
				assert(isPixel(frames) && frames > 0, 'Expected a positive integer frame count');
				assert(
					Number.isFinite(fps) && fps > 0 && Number.isFinite(frames / fps),
					'Expected a positive frame rate and finite clip duration'
				);

				const { x, y } = origin(column, row);
				assert(
					isPixel(x + (frames - 1) * stride + width),
					'Sprite clip exceeds the safe integer range'
				);

				return SpriteClipType({ x, y, stride, frames, fps }, { asset });
			});
		}
	});
};
