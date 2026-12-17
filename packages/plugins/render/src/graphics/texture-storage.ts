import type { TextureAsset, TextureImage } from '../model';
import { imageMipCount, mipCount } from './frame';

export interface TextureCreation<T> {
	readonly value: T;
	readonly pending?: Promise<void>;
}

export interface SharedTexture<T> {
	readonly image: TextureImage;
	readonly variant: number;
	readonly value: T;
	references: number;
	pending?: Promise<void>;
}

/** Shares image storage across models independently of their sampler settings. */
export class TextureStorage<T> {
	readonly #images = new WeakMap<TextureImage, Map<number, SharedTexture<T>>>();

	public constructor(
		public readonly create: (source: TextureAsset, srgb: boolean) => TextureCreation<T>,
		public readonly destroy: (value: T) => void
	) {}

	public find(source: TextureAsset, srgb: boolean): SharedTexture<T> | undefined {
		const variants = this.#images.get(source.image);

		if (variants) {
			const levels = mipCount(source);
			const color = Number(srgb);
			const exact = variants.get((levels << 1) | color);

			// A non-mipmapped sampler can also use an existing full mip chain.
			return (
				exact ??
				(levels === 1
					? variants.get((imageMipCount(source.image) << 1) | color)
					: undefined)
			);
		}
	}

	public acquire(source: TextureAsset, srgb: boolean): SharedTexture<T> {
		const cached = this.find(source, srgb);

		if (cached) {
			cached.references++;
			return cached;
		}

		const { value, pending } = this.create(source, srgb);
		const { image } = source;
		const variant = (mipCount(source) << 1) | Number(srgb);
		const entry: SharedTexture<T> = { image, variant, value, references: 1 };
		let variants = this.#images.get(image);

		if (!variants) {
			variants = new Map();
			this.#images.set(image, variants);
		}

		variants.set(variant, entry);

		if (pending) {
			entry.pending = pending.then(
				() => {
					entry.pending = undefined;
				},
				(error: unknown) => {
					this.#forget(entry);
					throw error;
				}
			);
			// The model can be canceled before its generator reaches this promise.
			void entry.pending.catch(() => undefined);
		}

		return entry;
	}

	public release(entry: SharedTexture<T>): void {
		if (--entry.references === 0) {
			this.#forget(entry);
			this.destroy(entry.value);
		}
	}

	#forget(entry: SharedTexture<T>): void {
		const variants = this.#images.get(entry.image);

		if (variants?.get(entry.variant) === entry) {
			variants.delete(entry.variant);

			if (variants.size === 0) {
				this.#images.delete(entry.image);
			}
		}
	}
}
