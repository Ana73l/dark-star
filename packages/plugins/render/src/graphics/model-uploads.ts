import type { ModelAsset } from '../model';
import type { GraphicsBackend, ModelUpload } from './frame';

const UPLOAD_TIME_MS = 1.5;
const UPLOAD_BYTES = 4 * 1024 * 1024;
const UPLOAD_STEPS = 128;

interface Upload {
	readonly steps: ModelUpload;
	bytes: number;
}

const UploadStatus = { Ready: 0, Failed: 1 } as const;
type UploadStatus = (typeof UploadStatus)[keyof typeof UploadStatus];

/** Prepares referenced models incrementally. A waiting pipeline never holds up the queue. */
export class ModelUploads {
	readonly #models = new Map<ModelAsset, Upload | UploadStatus>();
	readonly #pending = new Map<ModelAsset, Upload>();
	#readyChanged = false;

	public constructor(public readonly backend: GraphicsBackend) {}

	/** Queues a decoded model on first use and reports whether it is ready to draw. */
	public ready(model: ModelAsset): boolean {
		const status = this.#models.get(model);

		if (status === undefined) {
			const upload = { steps: this.backend.prepare(model), bytes: 0 };
			this.#models.set(model, upload);
			this.#pending.set(model, upload);
		}

		return status === UploadStatus.Ready;
	}

	/** Advances queued work and reports whether more models can be drawn this tick. */
	public advance(): boolean {
		try {
			return this.#advance();
		} finally {
			this.backend.flushUploads?.();
		}
	}

	#advance(): boolean {
		let changed = this.#readyChanged;
		this.#readyChanged = false;

		if (this.#pending.size === 0) {
			return changed;
		}

		const deadline = performance.now() + UPLOAD_TIME_MS;
		let bytes = 0;
		let steps = 0;

		for (const [model, upload] of this.#pending) {
			let closeScope: (() => Promise<void>) | undefined;
			let pending: Promise<unknown> | undefined;
			let done = false;

			try {
				while (steps < UPLOAD_STEPS && (steps === 0 || performance.now() < deadline)) {
					// An oversized upload may run alone so large assets can still finish.
					if (bytes > 0 && bytes + upload.bytes > UPLOAD_BYTES) {
						break;
					}

					if (upload.bytes > 0) {
						closeScope ??= this.backend.beginUploadScope?.();
					}

					steps++;
					bytes += upload.bytes;
					const step = upload.steps.next();

					if (step.done) {
						done = true;
						break;
					}

					if (typeof step.value !== 'number') {
						upload.bytes = 0;
						pending = step.value;
						break;
					}

					upload.bytes = step.value;
				}
			} catch (error) {
				void closeScope?.().catch(() => undefined);
				this.#fail(model, upload, error);
				continue;
			}

			// Close the scope before advancing another model or submitting the frame.
			const validation = closeScope?.();
			const waiting =
				pending && validation
					? Promise.all([pending, validation])
					: (pending ?? validation);

			if (waiting) {
				this.#wait(model, upload, waiting, done);
			} else if (done) {
				this.#publish(model);
				changed = true;
			}

			if (this.#pending.has(model)) {
				break;
			}
		}

		return changed;
	}

	public release(model: ModelAsset): void {
		if (this.#models.delete(model)) {
			this.#pending.delete(model);
			this.backend.release(model);
		}
	}

	public clear(): void {
		this.#pending.clear();
		this.#models.clear();
		this.#readyChanged = false;
	}

	#wait(model: ModelAsset, upload: Upload, pending: Promise<unknown>, done: boolean): void {
		this.#pending.delete(model);
		void pending
			.then(() => {
				if (this.#models.get(model) === upload) {
					if (done) {
						this.#publish(model);
						this.#readyChanged = true;
					} else {
						this.#pending.set(model, upload);
					}
				}
			})
			.catch((error: unknown) => this.#fail(model, upload, error));
	}

	#publish(model: ModelAsset): void {
		this.backend.publishUpload?.(model);
		this.#pending.delete(model);
		this.#models.set(model, UploadStatus.Ready);
	}

	#fail(model: ModelAsset, upload: Upload, error: unknown): void {
		if (this.#models.get(model) === upload) {
			this.#pending.delete(model);
			this.#models.set(model, UploadStatus.Failed);
			this.backend.release(model);
			console.error('Could not prepare a render model', error);
		}
	}
}
