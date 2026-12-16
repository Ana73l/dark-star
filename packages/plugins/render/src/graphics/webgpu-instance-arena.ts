import { assert } from '@dark-star/ecs';

import {
	FLOAT32_BYTES,
	INSTANCE_ATTRIBUTE_FLOATS,
	INSTANCE_POSITION_FLOATS,
	type InstanceStream,
	type ModelBatch
} from './frame';

const MIN_SLAB_INSTANCES = 1024;
const PREFERRED_SLAB_INSTANCES = 1 << 19;
const MAX_UPLOAD_GAP_FLOATS = 64;
const DENSE_UPLOAD_RATIO = 0.6;
const VERTEX_BUFFER_USAGE = 32;
const COPY_DESTINATION_USAGE = 8;
const INSTANCE_USAGE = VERTEX_BUFFER_USAGE | COPY_DESTINATION_USAGE;

type InstanceBatch = Pick<ModelBatch, 'positions' | 'attributes' | 'count'>;

interface BufferHandle {
	destroy(): void;
}

interface InstanceDevice<TBuffer extends BufferHandle> {
	readonly limits: { readonly maxBufferSize: number };
	readonly queue: {
		writeBuffer(
			buffer: TBuffer,
			offset: number,
			data: Float32Array<ArrayBuffer>,
			start: number,
			count: number
		): void;
	};
	createBuffer(descriptor: object): TBuffer;
}

interface Range {
	start: number;
	end: number;
}

class SlabStream<TBuffer extends BufferHandle> {
	readonly #data: Float32Array<ArrayBuffer>;
	readonly #ranges: Range[] = [];
	#rangeCount = 0;
	#dirtyCount = 0;
	#first = Infinity;
	#last = 0;
	#ordered = true;

	public constructor(
		public readonly buffer: TBuffer,
		public readonly stride: number,
		capacity: number
	) {
		this.#data = new Float32Array(capacity * stride);
	}

	public stage(base: number, source: InstanceStream, count: number, full: boolean): void {
		const start = full ? 0 : source.start;
		const end = full ? count * this.stride : Math.min(source.end, count * this.stride);

		if (start < end) {
			const offset = base * this.stride;
			const destination = offset + start;
			const limit = offset + end;
			this.#data.set(source.data.subarray(start, end), destination);
			const previous = this.#ranges[this.#rangeCount - 1];

			if (previous && destination < previous.start) {
				this.#ordered = false;
			}

			const range = (this.#ranges[this.#rangeCount++] ??= { start: 0, end: 0 });
			range.start = destination;
			range.end = limit;
			this.#dirtyCount += end - start;
			this.#first = Math.min(this.#first, destination);
			this.#last = Math.max(this.#last, limit);
		}

		source.start = Infinity;
		source.end = 0;
	}

	public flush(queue: InstanceDevice<TBuffer>['queue']): void {
		if (this.#rangeCount === 0) {
			return;
		}

		if (this.#dirtyCount >= (this.#last - this.#first) * DENSE_UPLOAD_RATIO) {
			queue.writeBuffer(
				this.buffer,
				this.#first * FLOAT32_BYTES,
				this.#data,
				this.#first,
				this.#last - this.#first
			);
		} else {
			const ranges = this.#ordered
				? this.#ranges
				: this.#ranges.slice(0, this.#rangeCount).sort((a, b) => a.start - b.start);
			let { start, end } = ranges[0];

			for (let index = 1; index < this.#rangeCount; index++) {
				const range = ranges[index];

				if (range.start <= end + MAX_UPLOAD_GAP_FLOATS) {
					end = Math.max(end, range.end);
				} else {
					queue.writeBuffer(
						this.buffer,
						start * FLOAT32_BYTES,
						this.#data,
						start,
						end - start
					);
					start = range.start;
					end = range.end;
				}
			}

			queue.writeBuffer(this.buffer, start * FLOAT32_BYTES, this.#data, start, end - start);
		}

		this.#rangeCount = 0;
		this.#dirtyCount = 0;
		this.#first = Infinity;
		this.#last = 0;
		this.#ordered = true;
	}
}

class InstanceSlab<TBuffer extends BufferHandle> {
	public readonly positions: SlabStream<TBuffer>;
	public readonly attributes: SlabStream<TBuffer>;
	public allocations = 0;
	readonly #free: Range[];

	public constructor(device: InstanceDevice<TBuffer>, capacity: number) {
		const positions = device.createBuffer({
			size: capacity * INSTANCE_POSITION_FLOATS * FLOAT32_BYTES,
			usage: INSTANCE_USAGE
		});
		let attributes: TBuffer | undefined;

		try {
			attributes = device.createBuffer({
				size: capacity * INSTANCE_ATTRIBUTE_FLOATS * FLOAT32_BYTES,
				usage: INSTANCE_USAGE
			});
			this.positions = new SlabStream(positions, INSTANCE_POSITION_FLOATS, capacity);
			this.attributes = new SlabStream(attributes, INSTANCE_ATTRIBUTE_FLOATS, capacity);
		} catch (error) {
			positions.destroy();
			attributes?.destroy();

			throw error;
		}

		this.#free = [{ start: 0, end: capacity }];
	}

	public allocate(count: number): InstanceAllocation<TBuffer> | undefined {
		const free = this.#free;

		for (let index = 0; index < free.length; index++) {
			const range = free[index];

			if (range.end - range.start >= count) {
				const start = range.start;
				range.start += count;

				if (range.start === range.end) {
					free.splice(index, 1);
				}

				this.allocations++;

				return { slab: this, start, count };
			}
		}

		return undefined;
	}

	public free(start: number, count: number): void {
		const free = this.#free;
		let index = 0;

		while (index < free.length && free[index].end < start) {
			index++;
		}

		let end = start + count;
		const first = index;

		while (index < free.length && free[index].start <= end) {
			const range = free[index++];
			start = Math.min(start, range.start);
			end = Math.max(end, range.end);
		}

		free.splice(first, index - first, { start, end });
		this.allocations--;
	}

	public destroy(): void {
		this.positions.buffer.destroy();
		this.attributes.buffer.destroy();
	}
}

/** Stable instance offsets used by recorded draws until a batch outgrows its range. */
export interface InstanceAllocation<TBuffer extends BufferHandle> {
	readonly slab: InstanceSlab<TBuffer>;
	readonly start: number;
	readonly count: number;
}

/** Shares GPU storage and upload calls between model batches. */
export class InstanceArena<TBuffer extends BufferHandle> implements Disposable {
	readonly #slabs: InstanceSlab<TBuffer>[] = [];
	readonly #maxInstances: number;
	#nextSlabSize = MIN_SLAB_INSTANCES;
	#reserve = 0;

	public constructor(public readonly device: InstanceDevice<TBuffer>) {
		this.#maxInstances = Math.floor(
			device.limits.maxBufferSize / (INSTANCE_ATTRIBUTE_FLOATS * FLOAT32_BYTES)
		);
	}

	/** Sizes an empty arena up front to fit the currently visible instance batches. */
	public reserve(batches: readonly InstanceBatch[]): void {
		if (this.#slabs.length === 0) {
			let total = 0;

			for (const batch of batches) {
				total += batch.positions.data.length / INSTANCE_POSITION_FLOATS;
			}

			this.#reserve = Math.min(PREFERRED_SLAB_INSTANCES, 2 ** Math.ceil(Math.log2(total)));
		}
	}

	public stage(
		batch: InstanceBatch,
		allocation?: InstanceAllocation<TBuffer>
	): InstanceAllocation<TBuffer> {
		const required = batch.positions.data.length / INSTANCE_POSITION_FLOATS;
		const previous = allocation;

		if (!allocation || required > allocation.count) {
			allocation = this.#allocate(required);

			if (previous) {
				this.release(previous);
			}
		}

		const full = allocation !== previous;
		const { slab, start } = allocation;
		slab.positions.stage(start, batch.positions, batch.count, full);
		slab.attributes.stage(start, batch.attributes, batch.count, full);

		return allocation;
	}

	public flush(): void {
		for (const slab of this.#slabs) {
			slab.positions.flush(this.device.queue);
			slab.attributes.flush(this.device.queue);
		}
	}

	public release(allocation: InstanceAllocation<TBuffer>): void {
		const { slab, start, count } = allocation;
		slab.free(start, count);

		if (slab.allocations === 0) {
			this.#slabs.splice(this.#slabs.indexOf(slab), 1);
			slab.destroy();

			if (this.#slabs.length === 0) {
				this.#nextSlabSize = MIN_SLAB_INSTANCES;
			}
		}
	}

	public [Symbol.dispose](): void {
		for (const slab of this.#slabs) {
			slab.destroy();
		}

		this.#slabs.length = 0;
	}

	#allocate(count: number): InstanceAllocation<TBuffer> {
		for (const slab of this.#slabs) {
			const allocation = slab.allocate(count);

			if (allocation) {
				return allocation;
			}
		}

		assert(count <= this.#maxInstances, 'Model instances exceed the WebGPU buffer size limit');
		const capacity = Math.min(
			this.#maxInstances,
			Math.max(count, this.#nextSlabSize, this.#reserve)
		);
		const slab = new InstanceSlab(this.device, capacity);
		this.#slabs.push(slab);
		this.#reserve = 0;
		this.#nextSlabSize = Math.min(PREFERRED_SLAB_INSTANCES, capacity * 2);

		return slab.allocate(count)!;
	}
}
