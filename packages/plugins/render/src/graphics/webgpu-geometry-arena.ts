import { assert } from '@dark-star/ecs';

type BufferHandle = { destroy(): void };

type GeometryDevice<TBuffer extends BufferHandle> = {
	readonly limits: { readonly maxBufferSize: number };
	readonly queue: {
		writeBuffer(buffer: TBuffer, offset: number, data: Uint8Array<ArrayBuffer>): void;
	};
	createBuffer(descriptor: object): TBuffer;
};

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

const COPY_DESTINATION = 8;
const SLAB_BYTES = 256 * 1024;
const roundUp = (bytes: number, alignment: number): number =>
	Math.ceil(bytes / alignment) * alignment;

/** Packs static mesh streams into GPU buffers while keeping each draw's offsets stable. */
export class GeometryArena<TBuffer extends BufferHandle> implements Disposable {
	readonly #slabs: Slab<TBuffer>[] = [];

	public constructor(
		private readonly device: GeometryDevice<TBuffer>,
		private readonly usage: number
	) {}

	public upload(data: Uint8Array<ArrayBuffer>, alignment: number): GeometrySpan<TBuffer> {
		const size = roundUp(data.byteLength, Uint32Array.BYTES_PER_ELEMENT);
		assert(
			size <= this.device.limits.maxBufferSize,
			'Mesh stream exceeds the GPU buffer limit'
		);

		let span: GeometrySpan<TBuffer> | undefined;

		for (const slab of this.#slabs) {
			span = this.#allocate(slab, size, alignment);
			if (span) {
				break;
			}
		}

		if (!span) {
			const capacity = Math.min(Math.max(SLAB_BYTES, size), this.device.limits.maxBufferSize);
			const buffer = this.device.createBuffer({
				size: capacity,
				usage: this.usage | COPY_DESTINATION
			});
			const slab = { buffer, free: [{ start: 0, end: capacity }], used: 0 };
			this.#slabs.push(slab);
			span = this.#allocate(slab, size, alignment)!;
		}

		try {
			let bytes = data;

			if (size !== bytes.byteLength) {
				bytes = new Uint8Array(size);
				bytes.set(data);
			}

			this.device.queue.writeBuffer(span.slab.buffer, span.offset, bytes);
			return span;
		} catch (error) {
			this.release(span);
			throw error;
		}
	}

	public release(span: GeometrySpan<TBuffer>): void {
		const { slab, offset, size } = span;

		if (--slab.used === 0) {
			this.#slabs.splice(this.#slabs.indexOf(slab), 1);
			slab.buffer.destroy();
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
	}

	public [Symbol.dispose](): void {
		for (const slab of this.#slabs) {
			slab.buffer.destroy();
		}

		this.#slabs.length = 0;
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

			const remainders: Range[] = [];
			if (range.start < offset) {
				remainders.push({ start: range.start, end: offset });
			}
			if (end < range.end) {
				remainders.push({ start: end, end: range.end });
			}

			slab.free.splice(index, 1, ...remainders);
			slab.used++;
			return { slab, offset, size };
		}

		return undefined;
	}
}
