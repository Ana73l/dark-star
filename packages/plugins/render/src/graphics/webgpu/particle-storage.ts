import { assert } from '@dark-star/ecs';

import type { Origin } from '../../particles/emission';
import { PARTICLE_BYTES, type ParticlePage } from '../../particles/page';
import { PageStorage, type ParticleGeometry } from '../../particles/pass';
import type { ParticleProgram, ParticleSurface } from '../../particles/visual';

import { BufferUsage, type GpuBuffer, type GpuCommandEncoder, type GpuDevice } from './device';

type GeometryCache = WeakMap<ParticleSurface, ParticleGeometry<GpuBuffer>>;

/**
 * @internal
 *
 * Unordered pages own their buffer. Ordered pages share one storage binding
 * across an entire layer so a draw can reference any page by record index.
 * Motion dispatches still address only the live interval of their own page.
 */
export class GpuParticleStorage extends PageStorage<GpuBuffer> {
	public offset = 0;
	public motion?: GpuBuffer;
	public group?: object;

	public override [Symbol.dispose](): void {
		this.motion?.destroy();
		super[Symbol.dispose]();
	}
}

/**
 * Tracks the record ranges shared by a program and a single coordinate space.
 *
 * @remarks
 * `used` marks the next unused offset, including holes left by retired pages. `required`
 * counts new reservations since the previous preparation.
 */
interface Layer {
	readonly pages: Set<ParticlePage>;
	instances?: GpuBuffer;
	capacity: number;
	used: number;
	required: number;
}

/**
 * @internal
 *
 * Reserve stable record ranges for sorted layers. A world-space layer spans
 * render masks, whereas each local emitter has its own coordinate system.
 * Only growth or fragmentation moves live records. Never read them back,
 * since the CPU birth stream no longer contains integrated positions.
 */
export class ParticleArenas implements Disposable {
	readonly #layers = new WeakMap<ParticleProgram, Map<Origin | undefined, Layer>>();
	readonly #dirty = new Set<Layer>();
	readonly #retired: GpuBuffer[] = [];

	/**
	 * Reserves a page in the arena for its program and local emitter, or the shared
	 * world-space arena.
	 */
	public add(page: ParticlePage): void {
		let groups = this.#layers.get(page.program);

		if (!groups) {
			groups = new Map();
			this.#layers.set(page.program, groups);
		}

		let layer = groups.get(page.local);

		if (!layer) {
			layer = { pages: new Set(), capacity: 0, used: 0, required: 0 };
			groups.set(page.local, layer);
		}

		layer.pages.add(page);
		layer.required += page.capacity;
		this.#dirty.add(layer);
	}

	/**
	 * Allocates the pending page ranges and relocates live records when an arena fills.
	 *
	 * @remarks
	 * New queue writes run before commands encoded here. Copy only previously uploaded records
	 * so the relocation cannot overwrite new births. Keep the old buffer alive until the frame
	 * that references it has been submitted.
	 */
	public prepare(device: GpuDevice, commands: GpuCommandEncoder, cache: GeometryCache): void {
		this.#releaseRetired();

		for (const layer of this.#dirty) {
			let live = 0;

			for (const page of layer.pages) {
				live += page.capacity;
			}

			const resize = layer.used + layer.required > layer.capacity;

			if (resize) {
				const limit = Math.floor(
					device.limits.maxStorageBufferBindingSize / PARTICLE_BYTES
				);
				assert(
					live <= limit,
					'Sorted particle layer exceeds the WebGPU storage binding limit'
				);

				if (layer.instances) {
					this.#retired.push(layer.instances);
				}

				layer.capacity = Math.min(limit, Math.max(live, layer.capacity * 2));
				layer.instances = device.createBuffer({
					label: 'Dark Star sorted particle records',
					size: layer.capacity * PARTICLE_BYTES,
					usage:
						BufferUsage.Storage | BufferUsage.CopySource | BufferUsage.CopyDestination
				});
				layer.used = 0;
			}

			const buffer = layer.instances!;

			for (const page of layer.pages) {
				let storage = page.storage as GpuParticleStorage | undefined;

				if (!storage) {
					storage = new GpuParticleStorage(buffer, cache, page.program.surfaces, () => {
						layer.pages.delete(page);

						if (!layer.pages.size) {
							layer.instances?.destroy();
							this.#layers.get(page.program)!.delete(page.local);
						}
					});
					page.storage = storage;
				} else if (resize) {
					if (page.uploaded > page.first) {
						commands.copyBufferToBuffer(
							storage.instances,
							(storage.offset + page.first) * PARTICLE_BYTES,
							buffer,
							(layer.used + page.first) * PARTICLE_BYTES,
							(page.uploaded - page.first) * PARTICLE_BYTES
						);
					}

					storage.instances = buffer;
					storage.group = undefined;
				} else {
					continue;
				}

				storage.offset = layer.used;
				layer.used += page.capacity;
			}

			layer.required = 0;
		}

		this.#dirty.clear();
	}

	public [Symbol.dispose](): void {
		this.#releaseRetired();
	}

	/** Destroys the old buffers used as copy sources by the preceding submission. */
	#releaseRetired(): void {
		for (const buffer of this.#retired) {
			buffer.destroy();
		}

		this.#retired.length = 0;
	}
}
