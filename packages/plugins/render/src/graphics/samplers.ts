import { TextureFilter, TextureWrap, type TextureAsset } from '../model';
import { mipCount } from './frame';

export interface SamplerDescription {
	readonly wrapS: number;
	readonly wrapT: number;
	readonly minFilter: number;
	readonly magFilter: number;
	readonly minLinear: boolean;
	readonly mipLinear: boolean;
	readonly maxLod: number;
}

interface SamplerCreation<T> {
	readonly value: T;
	readonly pending?: Promise<void>;
}

export interface SharedSampler<T> {
	readonly key: string;
	readonly value: T;
	references: number;
	pending?: Promise<void>;
}

const wrapMode = (mode: number): number =>
	mode === TextureWrap.Repeat || mode === TextureWrap.MirroredRepeat
		? mode
		: TextureWrap.ClampToEdge;

/** Normalizes glTF settings before either backend creates a native sampler. */
export const describeSampler = (source: TextureAsset): SamplerDescription => {
	const min = source.minFilter;
	const withMips =
		min >= TextureFilter.NearestMipmapNearest && min <= TextureFilter.LinearMipmapLinear;
	const minLinear =
		min !== TextureFilter.Nearest &&
		min !== TextureFilter.NearestMipmapNearest &&
		min !== TextureFilter.NearestMipmapLinear;

	return {
		wrapS: wrapMode(source.wrapS),
		wrapT: wrapMode(source.wrapT),
		minFilter: withMips ? min : minLinear ? TextureFilter.Linear : TextureFilter.Nearest,
		magFilter:
			source.magFilter === TextureFilter.Nearest
				? TextureFilter.Nearest
				: TextureFilter.Linear,
		minLinear,
		mipLinear:
			min === TextureFilter.NearestMipmapLinear || min === TextureFilter.LinearMipmapLinear,
		maxLod: mipCount(source) - 1
	};
};

/** Shares sampler handles for compatible settings across model materials. */
export class SamplerCache<T> {
	readonly #entries = new Map<string, SharedSampler<T>>();

	public constructor(
		public readonly create: (description: SamplerDescription) => SamplerCreation<T>,
		public readonly destroy?: (value: T) => void
	) {}

	public acquire(source: TextureAsset): SharedSampler<T> {
		const description = describeSampler(source);
		const { wrapS, wrapT, minFilter, magFilter, maxLod } = description;
		const key = `${wrapS},${wrapT},${minFilter},${magFilter},${maxLod}`;
		const cached = this.#entries.get(key);

		if (cached) {
			cached.references++;
			return cached;
		}

		const { value, pending } = this.create(description);
		const entry: SharedSampler<T> = { key, value, references: 1 };
		this.#entries.set(key, entry);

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
			void entry.pending.catch(() => undefined);
		}

		return entry;
	}

	public release(entry: SharedSampler<T>): void {
		if (--entry.references === 0) {
			this.#forget(entry);
			this.destroy?.(entry.value);
		}
	}

	#forget(entry: SharedSampler<T>): void {
		if (this.#entries.get(entry.key) === entry) {
			this.#entries.delete(entry.key);
		}
	}
}
