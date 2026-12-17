import { assert } from '@dark-star/ecs';

import type { BufferStorage } from './buffer-storage';

interface Range {
	start: number;
	end: number;
}

interface Slab<TBuffer> {
	readonly buffer: TBuffer;
	readonly free: Range[];
	used: number;
}

export interface GeometrySpan<TBuffer> {
	readonly slab: Slab<TBuffer>;
	readonly offset: number;
	readonly size: number;
}

const SLAB_BYTES = 256 * 1024;
const roundUp = (bytes: number, alignment: number): number =>
	Math.ceil(bytes / alignment) * alignment;

/** Packs static mesh streams into GPU buffers while keeping each draw's offsets stable. */
export class GeometryArena<TBuffer> implements Disposable {
	readonly #slabs = new Set<Slab<TBuffer>>();
	readonly #available = new Set<Slab<TBuffer>>();
	readonly #sharedCapacity: number;

	public constructor(public readonly storage: BufferStorage<TBuffer, Uint8Array<ArrayBuffer>>) {
		this.#sharedCapacity = Math.min(SLAB_BYTES, storage.maxBufferSize);
	}

	public upload(data: Uint8Array<ArrayBuffer>, alignment: number): GeometrySpan<TBuffer> {
		const size = roundUp(data.byteLength, Uint32Array.BYTES_PER_ELEMENT);
		assert(size <= this.storage.maxBufferSize, 'Mesh stream exceeds the GPU buffer limit');

		let span: GeometrySpan<TBuffer> | undefined;

		if (size < this.#sharedCapacity) {
			for (const slab of this.#available) {
				span = this.#allocate(slab, size, alignment);

				if (span) {
					break;
				}
			}
		}

		span ??= this.#allocateBuffer(size);

		try {
			let bytes = data;

			if (size !== bytes.byteLength) {
				bytes = new Uint8Array(size);
				bytes.set(data);
			}

			this.storage.write(span.slab.buffer, span.offset, bytes);
			return span;
		} catch (error) {
			this.release(span);
			throw error;
		}
	}

	public release(span: GeometrySpan<TBuffer>): void {
		const { slab, offset, size } = span;

		if (--slab.used === 0) {
			this.#available.delete(slab);
			this.#slabs.delete(slab);
			this.storage.destroy(slab.buffer);
			return;
		}

		const free = slab.free;
		let first = 0;
		let start = offset;
		let end = offset + size;

		while (first < free.length && free[first].end < start) {
			first++;
		}

		let next = first;
		while (next < free.length && free[next].start <= end) {
			const range = free[next++];
			start = Math.min(start, range.start);
			end = Math.max(end, range.end);
		}

		free.splice(first, next - first, { start, end });
		this.#available.add(slab);
	}

	public [Symbol.dispose](): void {
		for (const slab of this.#slabs) {
			this.storage.destroy(slab.buffer);
		}

		this.#slabs.clear();
		this.#available.clear();
	}

	/** Allocates the first span at offset zero. Large streams take the entire buffer. */
	#allocateBuffer(size: number): GeometrySpan<TBuffer> {
		const capacity = Math.max(this.#sharedCapacity, size);
		const buffer = this.storage.create(capacity);
		const slab: Slab<TBuffer> = { buffer, free: [], used: 1 };
		this.#slabs.add(slab);

		if (size < capacity) {
			slab.free.push({ start: size, end: capacity });
			this.#available.add(slab);
		}

		return { slab, offset: 0, size };
	}

	#allocate(
		slab: Slab<TBuffer>,
		size: number,
		alignment: number
	): GeometrySpan<TBuffer> | undefined {
		for (let index = 0; index < slab.free.length; index++) {
			const range = slab.free[index];
			const offset = roundUp(range.start, alignment);
			const end = offset + size;

			if (end > range.end) {
				continue;
			}

			if (range.start < offset) {
				if (end < range.end) {
					slab.free.splice(index + 1, 0, { start: end, end: range.end });
				}

				range.end = offset;
			} else if (end < range.end) {
				range.start = end;
			} else {
				slab.free.splice(index, 1);

				if (slab.free.length === 0) {
					this.#available.delete(slab);
				}
			}

			slab.used++;
			return { slab, offset, size };
		}

		return undefined;
	}
}
