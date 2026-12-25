import { assetType, type AssetDescriptor } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

import { clipGroup, ModelClipType, type ClipGroup } from './clips';
import {
	describeAutoLods,
	describeLods,
	MODEL_KEY,
	type AutoLodLevel,
	type LodLevel,
	type LodPlan,
	type LodThreshold
} from './lods';
import type { MeshDescriptor } from './mesh';

/** Sampling options for a model's skeletal and rigid node animations. */
export interface BoneBakeOptions {
	/** Samples per second of source animation. Defaults to 30. */
	readonly fps?: number;
}

const DEFAULT_BAKE_FPS = 30;

/** A glTF or GLB location and the optional thresholds for its alternative models. */
export type ModelSource = {
	readonly url: string;
	/** Only selected glTF tracks need storage in the model's animation texture. */
	readonly bake?: { readonly fps: number; readonly names: readonly string[] };
	readonly lods?: readonly LodThreshold[];
	/** Simplification targets for the decoded model, resolved by the renderer at load time. */
	readonly autoLods?: readonly AutoLodLevel[];
};

/** Model dependencies loaded and retained for the lifetime of the base model. */
export type ModelInputs = {
	readonly lodModels?: readonly (MeshDescriptor | ModelDescriptor)[];
};

/**
 * Identifies external images created with {@link texture}.
 *
 * @remarks
 * The native renderer installs an image decoder for this type. Standalone
 * managers can use `assets.addLoader(TextureType, loader)` to install their own.
 * The decoder receives the original URL and owns the decoded image's lifetime.
 */
export const TextureType = assetType<{ url: string }>('@dark-star/graphics/texture');

/**
 * Identifies external models created with {@link model}.
 *
 * @remarks
 * The native renderer installs a glTF decoder for this type. Standalone managers
 * can supply a decoder with `assets.addLoader(ModelType, loader)`. Plain URL
 * registrations use extension loaders independently of this key.
 */
export const ModelType = assetType<ModelSource, ModelInputs>(MODEL_KEY);

/**
 * An image reference that can be shared by multiple material texture slots.
 * The asset manager assigns a single ID to repeated uses of the same descriptor.
 */
export type TextureDescriptor = ReturnType<typeof TextureType>;

/**
 * A model source whose URL is passed to the manager's {@link ModelType} loader.
 * The loader determines the representation of the decoded model.
 */
export interface ModelDescriptor extends AssetDescriptor<ModelSource, ModelInputs> {
	/**
	 * Configure GPU playback for the animations selected by `clips()`.
	 *
	 * @remarks
	 * Loading samples the node transforms and joint palettes once. Every instance
	 * shares those samples while keeping its own playback clock. A higher rate
	 * reduces interpolation error and increases memory use proportionally.
	 * The rate is independent of the world's tick rate.
	 *
	 * @param options - Sampling rate in frames per second, defaulting to 30.
	 * @returns A new descriptor preserving existing LOD settings.
	 */
	bakeBones(options?: BoneBakeOptions): ModelDescriptor;

	/**
	 * Returns a new descriptor with explicit alternatives for the complete model.
	 * Pass increasing distances or decreasing projected diameters in pixels.
	 */
	lods(...levels: readonly LodLevel[]): ModelDescriptor;

	/**
	 * Returns a new descriptor that generates simpler geometry from this file on load.
	 * With no arguments the renderer targets 50%, 20% and 5% of the original triangles
	 * at projected diameters of 128, 48 and 16 pixels. Replaces any previous LOD list.
	 *
	 * @remarks
	 * For a skinned model, select animations with `.clips()` after configuring the
	 * levels. The native renderer considers how vertices move in those clips when
	 * reducing the mesh. All generated levels share the original animation data.
	 *
	 * @param levels - Decreasing triangle ratios paired with distances or pixel diameters.
	 */
	autoLods(...levels: readonly AutoLodLevel[]): ModelDescriptor;

	/**
	 * Groups this model with references to its imported animation tracks.
	 * Call after configuring LODs. Each value names an animation in the file.
	 *
	 * @remarks
	 * The native loader looks up each name once, with exact case. An unknown
	 * name leaves its clip inactive and the other selections remain available.
	 * The renderer bakes each selected clip once at 30 samples per second unless
	 * `bakeBones()` specifies another rate. A missing clip uses the rest pose.
	 *
	 * @param names - Map from application keys to animation names in the file.
	 * @returns A registration group with the configured model and its named clips.
	 *
	 * @example
	 * ```ts
	 * const archer = model('/archer.glb')
	 * 	.clips({ idle: 'Idle', walk: 'Walking' });
	 * ```
	 */
	clips<const T extends Record<string, string>>(
		names: T
	): ClipGroup<ModelDescriptor, T, ReturnType<typeof ModelClipType>>;
}

/**
 * Declares an image dependency for a lit or unlit material.
 *
 * @remarks
 * Creating a descriptor performs no I/O. Reuse the same descriptor across
 * materials to share the decoded image within an asset manager.
 *
 * @param url - Image location passed unchanged to the texture loader.
 * @returns A descriptor suitable for a material's texture slots.
 * @throws If the URL is empty or contains only whitespace.
 *
 * @example
 * ```ts
 * import { material, texture, unlit } from '@dark-star/graphics';
 *
 * const paint = texture('/textures/paint.png');
 * const body = material({ baseColorTexture: paint, roughness: 0.4 });
 * const preview = unlit({ baseColorTexture: paint });
 * ```
 */
export const texture = (url: string): TextureDescriptor => {
	assert(typeof url === 'string' && url.trim().length > 0, 'Expected a texture URL');

	return TextureType({ url });
};

/**
 * Declares an external model for loading through {@link ModelType}.
 *
 * @remarks
 * Registration assigns an ID without fetching the file. The application's
 * model loader resolves relative locations and decodes the data on load.
 *
 * @param url - Model location passed unchanged to the loader.
 * @returns A reusable descriptor for registration with an asset manager.
 * @throws If the URL is empty or contains only whitespace.
 */
export const model = (url: string): ModelDescriptor => {
	assert(typeof url === 'string' && url.trim().length > 0, 'Expected a model URL');

	const describe = (
		plan?: LodPlan,
		fps = DEFAULT_BAKE_FPS,
		tracks?: readonly string[]
	): ModelDescriptor => {
		const source = ModelType(
			{
				url,
				...plan?.settings,
				...(tracks && { bake: Object.freeze({ fps, names: tracks }) })
			},
			plan?.models && { lodModels: plan.models }
		);

		// Copy the non-enumerable asset marker as well as the public fields.
		const asset: ModelDescriptor = Object.freeze(
			Object.defineProperties(
				{
					bakeBones: ({ fps: rate = DEFAULT_BAKE_FPS }: BoneBakeOptions = {}) => {
						assert(
							Number.isFinite(rate) && rate > 0,
							'Expected a positive animation sampling rate'
						);

						return describe(plan, rate, tracks);
					},
					lods: (...levels: readonly LodLevel[]) =>
						describe(describeLods(levels), fps, tracks),
					autoLods: (...levels: readonly AutoLodLevel[]) =>
						describe(describeAutoLods(levels), fps, tracks),
					clips: <const T extends Record<string, string>>(names: T) => {
						const selected = Object.freeze([...new Set(Object.values(names))]);
						const configured = describe(plan, fps, selected);

						return clipGroup(configured, names, (name) => {
							assert(
								typeof name === 'string' && name.trim(),
								'Expected a model animation name'
							);

							return ModelClipType({ name }, { asset: configured });
						});
					}
				},
				Object.getOwnPropertyDescriptors(source)
			)
		) as ModelDescriptor;

		return asset;
	};

	return describe();
};
