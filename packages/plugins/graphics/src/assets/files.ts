import { assetType } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

/**
 * @internal
 *
 * Creates a descriptor factory that preserves its literal loader key in TypeScript.
 * Texture and model sources both carry a URL, so this key distinguishes their types.
 *
 * @typeParam Key - Namespaced key used by the asset manager to select a decoder.
 * @param key - Stable key shared by every descriptor from this factory.
 * @returns A factory whose descriptors retain the specific file type.
 */
const fileType = <Key extends string>(key: Key) => {
    const create = assetType<{ url: string }>(key);

    return create;
};

/**
 * Identifies external images created with {@link texture}.
 *
 * @remarks
 * Register an image decoder with `assets.addLoader(TextureType, loader)` before
 * loading a material that references an image. The decoder receives the URL
 * as written and owns the lifetime of the decoded image.
 */
export const TextureType = fileType('@dark-star/graphics/texture');

/**
 * Identifies external models created with {@link model}.
 *
 * @remarks
 * Register a decoder with `assets.addLoader(ModelType, loader)` in each manager
 * that loads model descriptors. Plain URL registrations use extension loaders
 * independently of this key.
 */
export const ModelType = fileType('@dark-star/graphics/model');

/**
 * An image reference that can be shared by multiple material texture slots.
 * The asset manager assigns a single ID to repeated uses of the same descriptor.
 */
export type TextureDescriptor = ReturnType<typeof TextureType>;

/**
 * A model source whose URL is passed to the manager's {@link ModelType} loader.
 * The loader determines the representation of the decoded model.
 */
export type ModelDescriptor = ReturnType<typeof ModelType>;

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

    return ModelType({ url });
};
