import { assert } from '@dark-star/ecs';

import type { ModelAsset } from '../model';
import type { BufferStorage } from './buffer-storage';
import {
	FLOAT32_BYTES,
	INSTANCE_ATTRIBUTE_FLOATS,
	INSTANCE_POSITION_FLOATS,
	type InstanceStream,
	type ModelBatch
} from './frame';

const MIN_SLAB_INSTANCES = 1024;
const PREFERRED_SLAB_INSTANCES = 1 << 19;
const BATCH_CAPACITY_HEADROOM = 2;
const MAX_UPLOAD_GAP_FLOATS = 64;
const DENSE_UPLOAD_RATIO = 0.6;
type InstanceBatch = Pick<ModelBatch, 'positions' | 'attributes' | 'count'>;
type InstanceStorage<TBuffer> = BufferStorage<TBuffer, Float32Array<ArrayBuffer>>;
type InstanceOwner<TBuffer> = { allocation?: InstanceAllocation<TBuffer> };

interface Range {
	start: number;
	end: number;
}

class SlabStream<TBuffer> {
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

	public owns(base: number, source: InstanceStream): boolean {
		return (
			source.data.buffer === this.#data.buffer &&
			source.data.byteOffset === base * this.stride * FLOAT32_BYTES
		);
	}

	/** Gives the scene a persistent view into the CPU upload buffer. */
	public attach(base: number, source: InstanceStream): void {
		const offset = base * this.stride;
		this.#data.set(source.data, offset);
		source.data = this.#data.subarray(offset, offset + source.data.length);
	}

	public stage(
		base: number,
		source: InstanceStream,
		count: number,
		full: boolean,
		copy: boolean
	): void {
		const start = full ? 0 : source.start;
		const end = full ? count * this.stride : Math.min(source.end, count * this.stride);

		if (start < end) {
			const offset = base * this.stride;
			const destination = offset + start;
			const limit = offset + end;
			if (copy) {
				this.#data.set(source.data.subarray(start, end), destination);
			}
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

	public flush(storage: InstanceStorage<TBuffer>): void {
		if (this.#rangeCount === 0) {
			return;
		}

		if (this.#dirtyCount >= (this.#last - this.#first) * DENSE_UPLOAD_RATIO) {
			storage.write(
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
					storage.write(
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

			storage.write(this.buffer, start * FLOAT32_BYTES, this.#data, start, end - start);
		}

		this.#rangeCount = 0;
		this.#dirtyCount = 0;
		this.#first = Infinity;
		this.#last = 0;
		this.#ordered = true;
	}
}

class InstanceSlab<TBuffer> {
	public readonly positions: SlabStream<TBuffer>;
	public attributes?: SlabStream<TBuffer>;
	public allocations = 0;
	readonly #free: Range[];

	public constructor(
		public readonly storage: InstanceStorage<TBuffer>,
		public readonly capacity: number
	) {
		const positions = storage.create(capacity * INSTANCE_POSITION_FLOATS * FLOAT32_BYTES);

		try {
			this.positions = new SlabStream(positions, INSTANCE_POSITION_FLOATS, capacity);
		} catch (error) {
			storage.destroy(positions);
			throw error;
		}

		this.#free = [{ start: 0, end: capacity }];
	}

	public prepareAttributes(): SlabStream<TBuffer> {
		if (!this.attributes) {
			const stride = INSTANCE_ATTRIBUTE_FLOATS;
			const buffer = this.storage.create(this.capacity * stride * FLOAT32_BYTES);

			try {
				this.attributes = new SlabStream(buffer, stride, this.capacity);
			} catch (error) {
				this.storage.destroy(buffer);
				throw error;
			}
		}

		return this.attributes;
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
		this.storage.destroy(this.positions.buffer);
		if (this.attributes) {
			this.storage.destroy(this.attributes.buffer);
		}
	}
}

/** Stable instance offsets used by recorded draws until a batch outgrows its range. */
export interface InstanceAllocation<TBuffer> {
	readonly slab: InstanceSlab<TBuffer>;
	readonly start: number;
	readonly count: number;
	positions?: InstanceStream;
}

export interface InstanceDraw<TBuffer, TModel> {
	readonly model: TModel;
	allocation?: InstanceAllocation<TBuffer>;
	variant: number;
}

/** Keeps one instance allocation and shader variant per model in a camera's draw list. */
export class InstanceDraws<TBuffer, TModel> {
	public readonly active: InstanceDraw<TBuffer, TModel>[] = [];
	readonly #models = new Map<ModelAsset, InstanceDraw<TBuffer, TModel>>();

	public update(batches: readonly ModelBatch[], models: ReadonlyMap<ModelAsset, TModel>): void {
		this.active.length = batches.length;
		for (let index = 0; index < batches.length; index++) {
			const { model } = batches[index];
			let draw = this.#models.get(model);
			if (draw === undefined) {
				draw = { model: models.get(model)!, variant: 0 };
				this.#models.set(model, draw);
			}
			this.active[index] = draw;
		}
	}

	public release(model: ModelAsset, arena: InstanceArena<TBuffer>): boolean {
		const draw = this.#models.get(model);
		if (draw === undefined) {
			return false;
		}

		this.#models.delete(model);
		if (draw.allocation) {
			arena.release(draw.allocation);
		}
		return true;
	}

	public clear(arena: InstanceArena<TBuffer>): void {
		for (const { allocation } of this.#models.values()) {
			if (allocation) {
				// The retired view no longer needs a copy of the packed positions.
				allocation.positions = undefined;
				arena.release(allocation);
			}
		}
		this.#models.clear();
		this.active.length = 0;
	}
}

/** Shares GPU storage and upload calls between model batches. */
export class InstanceArena<TBuffer> implements Disposable {
	readonly #slabs: InstanceSlab<TBuffer>[] = [];
	readonly #maxInstances: number;
	#nextSlabSize = MIN_SLAB_INSTANCES;
	#reserve = 0;

	public constructor(public readonly storage: InstanceStorage<TBuffer>) {
		this.#maxInstances = Math.floor(
			storage.maxBufferSize / (INSTANCE_ATTRIBUTE_FLOATS * FLOAT32_BYTES)
		);
	}

	public get empty(): boolean {
		return this.#slabs.length === 0;
	}

	/** Reserves room for visible batches and for instances waiting on model preparation. */
	public reserve(batches: readonly InstanceBatch[], instanceCount = 0): void {
		if (this.#slabs.length === 0) {
			let total = 0;
			let visible = 0;

			for (const batch of batches) {
				total += batch.positions.data.length / INSTANCE_POSITION_FLOATS;
				visible += batch.count;
			}

			// Each new batch's instance stream can grow to twice its live count.
			total += Math.max(0, instanceCount - visible) * BATCH_CAPACITY_HEADROOM;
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
		}

		const full = allocation !== previous;
		const { slab, start } = allocation;
		try {
			if (batch.attributes.data.length !== 0) {
				slab.prepareAttributes().stage(start, batch.attributes, batch.count, full, true);
			}

			const positions = batch.positions;
			if (!slab.positions.owns(start, positions)) {
				slab.positions.attach(start, positions);
			}

			allocation.positions = positions;
			slab.positions.stage(start, positions, batch.count, full, false);
		} catch (error) {
			if (full) {
				this.release(allocation);
			}
			throw error;
		}

		if (full && previous) {
			this.release(previous);
		}

		return allocation;
	}

	public flush(): void {
		for (const slab of this.#slabs) {
			slab.positions.flush(this.storage);
			slab.attributes?.flush(this.storage);
		}
	}

	/** Stages changed active batches using the backend's existing draw-model order. */
	public uploadDirty(
		batches: readonly ModelBatch[],
		models: readonly InstanceOwner<TBuffer>[]
	): void {
		if (batches.length === 0) {
			return;
		}

		for (const batch of batches) {
			if (batch.count !== 0) {
				const model = models[batch.activeIndex];
				model.allocation = this.stage(batch, model.allocation);
			}
		}

		this.flush();
	}

	public release(allocation: InstanceAllocation<TBuffer>): void {
		const { slab, start, count, positions } = allocation;
		if (positions && slab.positions.owns(start, positions)) {
			positions.data = positions.data.slice();
		}
		allocation.positions = undefined;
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

		assert(count <= this.#maxInstances, 'Model instances exceed the GPU buffer size limit');
		const capacity = Math.min(
			this.#maxInstances,
			Math.max(count, this.#nextSlabSize, this.#reserve)
		);
		const slab = new InstanceSlab(this.storage, capacity);
		this.#slabs.push(slab);
		this.#reserve = 0;
		this.#nextSlabSize = Math.min(PREFERRED_SLAB_INSTANCES, capacity * 2);

		return slab.allocate(count)!;
	}
}
