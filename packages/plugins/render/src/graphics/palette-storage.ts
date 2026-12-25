import type { BakedBones } from '../animation/baked-bones';

/** @internal A backend owns one texture for all levels of the same baked model. */
export interface SharedPalette<T> {
	readonly source: BakedBones;
	readonly texture: T;
	references: number;
	pending?: Promise<void>;
}

/**
 * @internal
 *
 * Generated levels enter and leave the upload queue independently. Share their
 * immutable palette by bake identity so preparing a distant mesh first costs
 * one upload and releasing the base mesh cannot invalidate a surviving level.
 */
export class PaletteStorage<T> {
	readonly #entries = new WeakMap<BakedBones, SharedPalette<T>>();
	readonly #upload: (source: BakedBones) => T;
	readonly #destroy: (texture: T) => void;
	readonly #validation?: (create: boolean) => Promise<void> | undefined;

	public constructor(
		upload: (source: BakedBones) => T,
		destroy: (texture: T) => void,
		validation?: (create: boolean) => Promise<void> | undefined
	) {
		this.#upload = upload;
		this.#destroy = destroy;
		this.#validation = validation;
	}

	/**
	 * Reserve upload bandwidth only on a cache miss. Another level may finish
	 * uploading during the yield. WebGPU levels in a different validation
	 * scope wait for the first upload to succeed before using its texture.
	 */
	public *acquire(source: BakedBones): Generator<number | Promise<unknown>, SharedPalette<T>> {
		let budgeted = false;

		for (;;) {
			const cached = this.#entries.get(source);
			if (cached) {
				if (cached.pending && cached.pending !== this.#validation?.(false)) {
					yield cached.pending.catch(() => undefined);
					continue;
				}

				cached.references++;
				return cached;
			}

			if (budgeted) {
				break;
			}

			budgeted = true;
			yield source.samples.byteLength;
		}

		const texture = this.#upload(source);
		const pending = this.#validation?.(true);
		const entry: SharedPalette<T> = { source, texture, references: 1, pending };
		this.#entries.set(source, entry);

		void pending?.then(
			() => {
				entry.pending = undefined;
			},
			() => this.#forget(entry)
		);

		return entry;
	}

	/** Release the GPU allocation after its last prepared level is unloaded. */
	public release(entry: SharedPalette<T>): void {
		if (--entry.references === 0) {
			this.#forget(entry);
			this.#destroy(entry.texture);
		}
	}

	#forget(entry: SharedPalette<T>): void {
		if (this.#entries.get(entry.source) === entry) {
			this.#entries.delete(entry.source);
		}
	}
}
