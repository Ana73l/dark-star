import { alignToCacheLine, assert } from '@dark-star/misc';
import type { TypedArray } from '@dark-star/misc';
import { f32 } from '@dark-star/schema';
import type { DataFromSchema, MutableSchemaViewSoA, ReadonlySchemaViewSoA, Schema, SoAContainer } from '@dark-star/schema';

import type { EventDescriptor } from './event';

/**
 * A page span yielded when reading events in batches.
 *
 * @typeParam T - Schema describing the fields of the stored data.
 */
export type EventBatch<T extends Schema> = [count: number, arrays: Readonly<SoAContainer<T>>];

/**
 * Read-only access to the published event rows.
 *
 * @typeParam T - Schema describing the fields of the stored data.
 */
export interface EventStreamReader<T extends Schema = Schema> extends Iterable<EventBatch<T>> {
	/**
	 * Maximum number of entities or records per page.
	 */
	readonly pageCapacity: number;
	/**
	 * Number of entries in the active range.
	 */
	readonly count: number;
	/**
	 * Obtains a read-only view of an event by its logical index.
	 *
	 * @param index - Zero-based index across visible producer lanes.
	 * @returns A read-only view of the indexed event.
	 */
	get(index: number): ReadonlySchemaViewSoA<T>;
	/**
	 * Rebinds a reusable event view to the requested event.
	 *
	 * @param index - Zero-based index across visible producer lanes.
	 * @param target - Existing read-only view to rebind.
	 */
	getInto(index: number, target: ReadonlySchemaViewSoA<T>): void;
	/**
	 * Visits every visible event in lane order.
	 *
	 * @param callback - Receives an event view and its logical index. Copy values that must outlive
	 *   the callback.
	 */
	each(callback: (event: ReadonlySchemaViewSoA<T>, index: number) => void): void;
}

/**
 * Write access to the event stream and read access to currently visible rows.
 *
 * @typeParam T - Schema describing the fields of the stored data.
 */
export interface EventStreamWriter<T extends Schema = Schema> extends EventStreamReader<T> {
	/**
	 * Appends an event to this producer's lane.
	 *
	 * @param data - Partial event fields. Unspecified fields use their empty values.
	 * @returns True when emitted, or false when the stream is disposed or has zero capacity.
	 */
	emit(data?: Partial<DataFromSchema<T>>): boolean;
	/**
	 * Appends a batch to this producer's lane in column order. Each column must provide
	 * the raw storage for at least `count` rows, including all elements of multi-element fields.
	 * The stream copies the data before returning, so the caller can reuse the columns.
	 *
	 * @param count - Number of rows to append.
	 * @param columns - Typed arrays holding the encoded fields, beginning at row zero.
	 * @returns True when rows were written, or false for an empty batch, disposed stream, or zero capacity.
	 * @throws If the count is invalid or a column has insufficient or incompatible storage.
	 */
	emit(count: number, columns: SoAContainer<T>): boolean;
	/**
	 * Clears the visible rows and schedules a clear for publication.
	 */
	clear(): void;
}

/**
 * A published update to one producer's lane.
 */
export type EventLaneChange = {
	/**
	 * Identifier of the thread or lane publishing the change.
	 */
	producer: number;
	/**
	 * Number of entries in the active range.
	 */
	count: number;
	/**
	 * Signals that the declared stream counts were cleared before applying this update.
	 */
	clear?: true;
	/**
	 * Page storage or the subset selected by this operation.
	 */
	pages?: {
		/**
		 * First index of the range, inclusive.
		 */
		start: number;
		/**
		 * New page buffers in lane order starting at the supplied page index.
		 */
		buffers: readonly ArrayBufferLike[];
	};
};

/**
 * @internal
 *
 * One buffer page of event rows and the field arrays backed by it.
 *
 * @typeParam T - Schema describing the fields of the stored data.
 */
type EventPage<T extends Schema> = {
	/**
	 * Backing memory for the data being read or written.
	 */
	buffer: ArrayBufferLike;
	/**
	 * Field arrays backed by the current page buffer.
	 */
	arrays: SoAContainer<T>;
};

/**
 * @internal
 *
 * Pages and counters belonging to a single producer of an event.
 *
 * @typeParam T - Schema describing the fields of the stored data.
 */
type EventLane<T extends Schema> = {
	/**
	 * Page storage or the subset selected by this operation.
	 */
	pages: EventPage<T>[];
	/**
	 * Number of entries in the active range.
	 */
	count: number;
};

type EventRowWriter<T extends Schema> =
	(arrays: SoAContainer<T>, row: number, data?: Partial<DataFromSchema<T>>) => void;

/**
 * Stores event rows in separate producer lanes and exposes the visible rows for iteration.
 *
 * @remarks Each producer appends to its own lane. Changes are published through the event
 *   registry.
 * @typeParam T - Schema describing the fields of the stored data.
 */
export class EventStream<T extends Schema = Schema> implements EventStreamWriter<T>, Disposable {
	/**
	 * Registered descriptor being resolved or configured.
	 */
	public readonly descriptor: EventDescriptor<T>;
	/**
	 * @private
	 *
	 * Identifier of the thread or lane publishing the change.
	 */
	readonly #producer: number;
	/**
	 * @private
	 *
	 * Whether the local producer allocates event pages in shared memory.
	 */
	readonly #useSharedBuffer: boolean;
	/**
	 * @private
	 *
	 * Callback that tells the owning registry a lane update is pending.
	 */
	#onChanged?: () => void;
	/**
	 * @private
	 *
	 * Producer lane whose pages and counters this stream may write.
	 */
	readonly #local: EventLane<T> = { pages: [], count: 0 };
	// A batch can use columns from this stream as its source.
	readonly #localPageBuffers = new WeakSet<ArrayBufferLike>();
	/**
	 * @private
	 *
	 * All visible producer lanes in producer ID order.
	 */
	readonly #lanes: (EventLane<T> | undefined)[] = [];
	/**
	 * @private
	 *
	 * Byte offset of each field array within an event page.
	 */
	readonly #fieldOffsets: number[] = [];
	/**
	 * @private
	 *
	 * Number of typed array elements occupied by one event for each field.
	 */
	readonly #fieldStrides: number[] = [];
	readonly #fieldZeros: (number | bigint)[] = [];
	/**
	 * @private
	 *
	 * Schema keys corresponding to the offsets and strides.
	 */
	readonly #fieldNames: string[];
	/**
	 * @private
	 *
	 * Size of the encoded or allocated storage in bytes.
	 */
	readonly #byteLength: number;
	/**
	 * @private
	 *
	 * Reusable writable row view bound during local emission.
	 */
	#writer?: MutableSchemaViewSoA<T>;
	readonly #writeRow: EventRowWriter<T>;
	/**
	 * @private
	 *
	 * Number of entries in the active range.
	 */
	#count = 0;
	/**
	 * @private
	 *
	 * Number of local page buffers already announced to the other worlds.
	 */
	#publishedPages = 0;
	/**
	 * @private
	 *
	 * Whether a local count or page change is awaiting publication.
	 */
	#changed = false;
	/**
	 * @private
	 *
	 * Whether the next publication must carry a clear flag.
	 */
	#cleared = false;
	/**
	 * @private
	 *
	 * Whether further emission is disabled because the stream was disposed.
	 */
	#disposed = false;

	/**
	 * Creates a stream and its initial local producer state.
	 *
	 * @param descriptor - Schema and page layout for the event.
	 * @param useSharedBuffer - Whether the allocated pages can be shared with workers.
	 * @param producer - Index of the producer that owns writes to this stream.
	 * @param onChanged - Callback that marks the stream for publication.
	 */
	constructor(descriptor: EventDescriptor<T>, useSharedBuffer = false, producer = 0, onChanged?: () => void) {
		this.descriptor = descriptor;
		this.#producer = producer;
		this.#useSharedBuffer = useSharedBuffer;
		this.#onChanged = onChanged;
		this.#lanes[producer] = this.#local;
		this.#fieldNames = Object.keys(descriptor.schema);

		let offset = 0;
		for (const name of this.#fieldNames) {
			const field = descriptor.schema[name];
			const start = alignToCacheLine(offset);
			this.#fieldOffsets.push(start);
			this.#fieldStrides.push(field.bytes / field.typedArray.BYTES_PER_ELEMENT);
			this.#fieldZeros.push(new field.typedArray(1)[0]);
			offset = start + descriptor.pageCapacity * field.bytes;
		}
		this.#byteLength = offset;
		this.#writeRow = this.#prepareRowWriter();
	}

	/**
	 * Reports the maximum events per page.
	 *
	 * @returns The number of rows each page holds.
	 */
	public get pageCapacity(): number {
		return this.descriptor.pageCapacity;
	}

	/**
	 * Reports the number of visible events across producers.
	 *
	 * @returns The total visible event count.
	 */
	public get count(): number {
		return this.#count;
	}

	/**
	 * Writes one event into the local producer lane, allocating a page if necessary.
	 *
	 * @param data - Fields to store for the emitted event.
	 * @returns True when written, or false when the stream is disposed or has zero capacity.
	 */
	public emit(data?: Partial<DataFromSchema<T>>): boolean;
	/**
	 * Copies rows from raw field columns into the local producer lane.
	 *
	 * @param count - Number of rows to append.
	 * @param columns - Typed arrays holding at least `count` rows of encoded fields.
	 * @returns True when rows were written, or false for an empty batch, disposed stream, or zero capacity.
	 */
	public emit(count: number, columns: SoAContainer<T>): boolean;
	public emit(data?: Partial<DataFromSchema<T>> | number, columns?: SoAContainer<T>): boolean {
		const capacity = this.pageCapacity;
		if (capacity === 0 || this.#disposed) {
			return false;
		}
		if (typeof data === 'number') {
			return this.#emitBatch(data, capacity, columns);
		}

		const local = this.#local;
		const pageIndex = Math.floor(local.count / capacity);
		const row = local.count % capacity;
		const page = local.pages[pageIndex] ?? this.#allocateLocalPage();

		this.#writeRow(page.arrays, row, data);
		local.count++;
		this.#count++;
		this.#markChanged();

		return true;
	}

	#emitBatch(count: number, capacity: number, columns?: SoAContainer<T>): boolean {
		if (count === 0) {
			return false;
		}
		assert(
			Number.isSafeInteger(count) && count > 0 && Number.isSafeInteger(this.#count + count),
			'Invalid event batch count'
		);
		assert(columns, 'Event batch columns are required');

		const names = this.#fieldNames;
		const strides = this.#fieldStrides;
		let copies: Map<string, TypedArray> | undefined;
		for (let field = 0; field < names.length; field++) {
			const name = names[field];
			const source: TypedArray = columns[name];
			const length = count * strides[field];
			assert(
				ArrayBuffer.isView(source) && source.length >= length &&
					(length === 0 || typeof source[0] === typeof this.#fieldZeros[field]),
				'Incomplete or incompatible event batch column'
			);
			if (length > 0 && this.#localPageBuffers.has(source.buffer)) {
				// Copy before writing any pages so an append cannot overwrite its own source.
				(copies ??= new Map()).set(name, source.slice(0, length));
			}
		}

		const local = this.#local;
		const end = local.count + count;
		let sourceRow = 0;
		let destinationRow = local.count;
		while (destinationRow < end) {
			const pageIndex = Math.floor(destinationRow / capacity);
			const row = destinationRow % capacity;
			const span = Math.min(end - destinationRow, capacity - row);
			const page = local.pages[pageIndex] ?? this.#allocateLocalPage();
			for (let field = 0; field < names.length; field++) {
				const name = names[field];
				const stride = strides[field];
				if (stride === 0) {
					continue;
				}
				const source = copies?.get(name) ?? columns[name];
				const start = sourceRow * stride;
				const length = span * stride;
				const values = start === 0 && length === source.length ? source : source.subarray(start, start + length);
				page.arrays[name].set(values as never, row * stride);
			}
			sourceRow += span;
			destinationRow += span;
		}
		local.count = end;
		this.#count += count;
		this.#markChanged();
		return true;
	}

	/**
	 * Resets visible counts across lanes and publishes the clear without freeing their pages.
	 */
	public clear(): void {
		if (this.#count === 0) {
			return;
		}

		this.resetCounts();
		this.#cleared = true;
		this.#markChanged();
	}

	/**
	 * Creates a read-only view of the addressed event.
	 *
	 * @throws If the index is outside the visible range.
	 * @param index - Zero-based index across visible producer lanes.
	 * @returns A read-only view backed by the event page.
	 */
	public get(index: number): ReadonlySchemaViewSoA<T> {
		return this.#getView(index);
	}

	/**
	 * Rebinds the caller's read view to a visible event.
	 *
	 * @param index - Zero-based event index across visible lanes.
	 * @param target - View to rebind to the event.
	 */
	public getInto(index: number, target: ReadonlySchemaViewSoA<T>): void {
		this.#getView(index, target);
	}

	/**
	 * Walks visible rows and reuses a read-only view for each callback.
	 *
	 * @param callback - Receives each event and its zero-based logical index.
	 */
	public each(callback: (event: ReadonlySchemaViewSoA<T>, index: number) => void): void {
		let view: ReadonlySchemaViewSoA<T> | undefined;
		let index = 0;

		for (const [count, arrays] of this) {
			view ??= this.descriptor.createReadonlyInstance(arrays);
			view.__arrays = arrays;

			for (let row = 0; row < count; row++) {
				view.__index = row;
				callback(view, index++);
			}
		}
	}

	/**
	 * Iterates the visible producer pages in batches.
	 *
	 * @returns An iterator over visible event batches.
	 */
	public *[Symbol.iterator](): IterableIterator<EventBatch<T>> {
		const capacity = this.pageCapacity;
		for (const lane of this.#lanes) {
			if (!lane) {
				continue;
			}

			let remaining = lane.count;
			for (let page = 0; remaining > 0; page++) {
				const count = Math.min(capacity, remaining);
				yield [count, lane.pages[page].arrays];
				remaining -= count;
			}
		}
	}

	/**
	 * Reports local lane counts and newly allocated pages, then clears its dirty flags.
	 *
	 * @returns The local lane update for publication.
	 */
	public drainChanges(): EventLaneChange {
		const change: EventLaneChange = { producer: this.#producer, count: this.#local.count };
		const pages = this.#local.pages;

		if (this.#publishedPages < pages.length) {
			change.pages = {
				start: this.#publishedPages,
				buffers: pages.slice(this.#publishedPages).map((page) => page.buffer)
			};
			this.#publishedPages = pages.length;
		}

		if (this.#cleared) {
			change.clear = true;
		}

		this.#changed = false;
		this.#cleared = false;

		return change;
	}

	/**
	 * Clears the visible counts while retaining the allocated event pages.
	 */
	public resetCounts(): void {
		for (const lane of this.#lanes) {
			if (lane) {
				lane.count = 0;
			}
		}

		this.#count = 0;
	}

	/**
	 * Applies a published update to the corresponding producer lane.
	 *
	 * @param change - Producer lane metadata and any new page buffers.
	 */
	public applyChange(change: EventLaneChange): void {
		const lane = this.#lanes[change.producer] ??= { pages: [], count: 0 };
		const pages = change.pages;

		if (pages && change.producer !== this.#producer) {
			assert(pages.start === lane.pages.length, 'Event producer pages are out of order');

			for (const buffer of pages.buffers) {
				lane.pages.push(this.#createPage(buffer));
			}
		}

		assert(change.count >= 0 && change.count <= lane.pages.length * this.pageCapacity, 'Invalid event count');

		this.#count += change.count - lane.count;
		lane.count = change.count;
	}

	/** @internal Refreshes committed counts for already attached producer lanes. */
	public refreshCounts(counts: Float64Array, start: number, producerCount: number): void {
		// Resource synchronization can call a worker-local writer before main commits the counts.
		if (this.#cleared) {
			return;
		}

		let total = 0;
		const capacity = this.pageCapacity;
		for (let producer = 0; producer < producerCount; producer++) {
			const lane = this.#lanes[producer];
			const count = producer === this.#producer && this.#changed
				? this.#local.count
				: counts[start + producer];
			assert(count >= 0 && count <= (lane?.pages.length ?? 0) * capacity, 'Invalid event count');
			if (lane) {
				lane.count = count;
			}
			total += count;
		}
		this.#count = total;
	}

	/**
	 * Drops lane references and clears local publication state.
	 */
	public dispose(): void {
		this.#disposed = true;
		this.#onChanged = undefined;
		this.#writer = undefined;
		this.#local.pages.length = 0;
		this.#lanes.length = 0;
		this.#count = 0;
	}

	/**
	 * Releases the stream through the disposable protocol.
	 */
	public [Symbol.dispose](): void {
		this.dispose();
	}

	/**
	 * @private
	 *
	 * Locates an event within the visible lanes and rebinds the supplied view.
	 *
	 * @throws If the requested index is outside the visible range.
	 * @param index - Logical event index across visible lanes.
	 * @param target - View rebound to the selected row.
	 * @returns The rebound read-only view.
	 */
	#getView(index: number, target?: ReadonlySchemaViewSoA<T>): ReadonlySchemaViewSoA<T> {
		assert(Number.isInteger(index) && index >= 0 && index < this.#count, 'Event index is out of range');

		const capacity = this.pageCapacity;
		for (const lane of this.#lanes) {
			if (!lane) {
				continue;
			}

			if (index >= lane.count) {
				index -= lane.count;
				continue;
			}

			const { arrays } = lane.pages[Math.floor(index / capacity)];
			const row = index % capacity;
			if (!target) {
				return this.descriptor.createReadonlyInstance(arrays, row);
			}

			target.__arrays = arrays;
			target.__index = row;
			return target;
		}

		assert(false, 'Event lane is missing');
	}

	/**
	 * @private
	 *
	 * Constructs field arrays backed by an allocated or received page buffer.
	 *
	 * @param buffer - Backing storage for the page.
	 * @returns The page and its field arrays.
	 */
	#createPage(buffer: ArrayBufferLike): EventPage<T> {
		assert(buffer.byteLength === this.#byteLength, 'Invalid event page size');

		const arrays: Record<string, TypedArray> = {};
		for (let i = 0; i < this.#fieldNames.length; i++) {
			const name = this.#fieldNames[i];
			const field = this.descriptor.schema[name];
			// @ts-expect-error: Typed array constructors also accept shared buffers.
			arrays[name] = new field.typedArray(buffer, this.#fieldOffsets[i], this.pageCapacity * this.#fieldStrides[i]);
		}

		return { buffer, arrays: arrays as SoAContainer<T> };
	}

	#allocateLocalPage(): EventPage<T> {
		const Buffer = this.#useSharedBuffer ? SharedArrayBuffer : ArrayBuffer;
		const page = this.#createPage(new Buffer(this.#byteLength));
		this.#local.pages.push(page);
		this.#localPageBuffers.add(page.buffer);
		return page;
	}

	#prepareRowWriter(): EventRowWriter<T> {
		const names = this.#fieldNames;
		const schema = this.descriptor.schema;
		// Primitive numeric fields share this direct typed-array setter.
		if (!names.every((name, i) => this.#fieldStrides[i] === 1 &&
			schema[name].createDescriptorSoA === f32.createDescriptorSoA)) {
			return this.#writeView;
		}

		const zeros = this.#fieldZeros;
		if (names.length === 3) {
			const [first, second, third] = names;
			const [firstZero, secondZero, thirdZero] = zeros;
			return (arrays, row, data) => {
				const a = data?.[first] as number | bigint | undefined;
				arrays[first][row] = a === undefined ? firstZero : a;
				const b = data?.[second] as number | bigint | undefined;
				arrays[second][row] = b === undefined ? secondZero : b;
				const c = data?.[third] as number | bigint | undefined;
				arrays[third][row] = c === undefined ? thirdZero : c;
			};
		}
		return (arrays, row, data) => {
			for (let field = 0; field < names.length; field++) {
				const name = names[field];
				const value = data?.[name] as number | bigint | undefined;
				arrays[name][row] = value === undefined ? zeros[field] : value;
			}
		};
	}

	/**
	 * @private
	 *
	 * Sets the event's fields in the selected page row.
	 *
	 * @param arrays - Field arrays of the destination page.
	 * @param row - Row to initialize.
	 * @param data - Fields to write to the row.
	 */
	#writeView(arrays: SoAContainer<T>, row: number, data?: Partial<DataFromSchema<T>>): void {
		const view = this.#writer ??= this.descriptor.createInstance(arrays, row);
		view.__arrays = arrays;
		view.__index = row;
		const fields: DataFromSchema<T> = view;

		for (let i = 0; i < this.#fieldNames.length; i++) {
			const name = this.#fieldNames[i] as keyof T;
			const value = data?.[name];

			if (value !== undefined) {
				fields[name] = value;
				continue;
			}

			const array = arrays[name];
			const stride = this.#fieldStrides[i];
			const start = row * stride;
			const zero = this.#fieldZeros[i];
			for (let j = start; j < start + stride; j++) {
				array[j] = zero as never;
			}
		}
	}

	/**
	 * @private
	 *
	 * Marks a local lane update and notifies the owning registry.
	 */
	#markChanged(): void {
		if (!this.#changed && this.#onChanged) {
			this.#changed = true;
			this.#onChanged();
		}
	}
}
