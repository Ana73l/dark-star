import { assert } from '@dark-star/misc';
import {
	buildColumnLayout, calculatePageBufferSize, createColumn,
	isAoSComponent, isDataComponent, isEntityComponent, isPairComponent, NIL_ID, SoAColumn
} from '@dark-star/entities';
import type { Column, DataComponent, EntityId, SpawnDefinition } from '@dark-star/entities';
import type { ComponentEditValue, EntitySpawnBatch } from '@dark-star/entities/internal';

import { decodeDefinition, definitionBytes, encodeDefinition } from './spawn-packet';
import { MAX_COMMAND_BYTES, type ComponentResolver } from './command-types';

/**
 * @internal
 *
 * Initializes one staged entity through writable component views.
 *
 * @param args - Views in the requested order, followed by the index for bulk initialization.
 */
type Initializer = (...args: any[]) => void;

/**
 * @internal
 *
 * Broadcasts scalar defaults across a contiguous range in native typed-array code.
 * Fixed-width strings need the column encoder to handle padding and truncation.
 */
const fillDefaults = (column: SoAColumn<any>, data: NonNullable<ComponentEditValue>, start: number, end: number): void => {
	for (const name in column.component.schema) {
		const value = data[name];
		if (typeof value === 'string') {
			for (let row = start; row < end; row++) {
				column.set(row, data);
			}
			return;
		}
		if (value !== undefined) {
			column.arrays[name].fill(value as never, start, end);
		}
	}
};

/**
 * @internal
 *
 * Reusable backing buffer and component column views for staged spawn rows.
 */
type SpawnStorage = {
	/**
	 * Layout describing columns and their order.
	 */
	layout: SpawnLayout;
	/**
	 * Number of rows or entries the storage can hold.
	 */
	capacity: number;
	/**
	 * The byte count or view of the backing data.
	 */
	bytes: Uint8Array;
	/**
	 * Component columns in their layout order.
	 */
	columns: (Column<DataComponent> | undefined)[];
	/**
	 * Byte offset and row stride used to copy each encoded span of field data.
	 */
	spans: { offset: number; stride: number }[];
};

/**
 * @internal
 *
 * Maps staged data columns back to their positions in the declared shape.
 */
export class SpawnLayout {
	/**
	 * Component descriptors in the order used by this operation.
	 */
	public readonly components: DataComponent[] = [];
	/**
	 * Component indices that contribute writable initializer arguments.
	 */
	public readonly indices: number[] = [];
	/**
	 * Maximum per-row staging capacity required by the component layout.
	 */
	public readonly stride: number;

	/**
	 * Builds the data-column mapping for the shape in declaration order.
	 *
	 * @param shape - Shape described by the layout.
	 */
	constructor(shape: SpawnDefinition) {
		let stride = 0;
		for (let i = 0, count = shape.components.length; i < count; i++) {
			const component = shape.components[i];
			const data = isPairComponent(component) ? component.dataComponent : component;
			if (!isDataComponent(data) || isEntityComponent(data)) {
				continue;
			}

			this.components.push(data);
			this.indices.push(i);
			if (isAoSComponent(data)) {
				stride += data.bytes;
			} else {
				for (const key in data.schema) {
					stride += data.schema[key].bytes;
				}
			}
		}
		this.stride = stride;
	}

	/**
	 * Compares column descriptors to decide whether initialized storage can be reused.
	 *
	 * @param other - Candidate layout for the same storage.
	 * @returns True when their column layouts are compatible.
	 */
	public matches(other: SpawnLayout): boolean {
		return this === other || (this.components.length === other.components.length &&
			this.components.every((component, i) => component === other.components[i] && this.indices[i] === other.indices[i]));
	}

	/**
	 * Allocates staged column storage for a requested number of rows.
	 *
	 * @param capacity - Rows reserved by the backing storage.
	 * @returns Scratch storage matching the layout.
	 */
	public allocate(capacity: number): SpawnStorage {
		const entries = buildColumnLayout(this.components.map(component => ({ component, componentId: NIL_ID })), capacity);
		const start = entries[0]?.byteOffset ?? 0;
		// The table layout includes an entity column and uses 32-bit alignment.
		const size = entries.length > 0 ? (calculatePageBufferSize(this.components, capacity) - start) >>> 0 : 0;
		const bytes = new Uint8Array(size);
		const columns: (Column<DataComponent> | undefined)[] = [];
		const spans: SpawnStorage['spans'] = [];

		for (let i = 0; i < entries.length; i++) {
			const { component, byteOffset } = entries[i];
			const offset = (byteOffset - start) >>> 0;
			const column = createColumn(component, bytes.buffer, offset, capacity);
			columns[this.indices[i]] = column;

			if (column instanceof SoAColumn) {
				for (const array of Object.values(column.arrays)) {
					spans.push({ offset: array.byteOffset, stride: array.byteLength / capacity });
				}
			} else {
				spans.push({ offset, stride: component.bytes });
			}
		}
		return { layout: this, capacity, bytes, columns, spans };
	}
}

/**
 * @internal
 *
 * A contiguous run of spawn IDs and packed values owned by one command stream.
 */
export class SpawnBatch implements EntitySpawnBatch {
	/**
	 * @private
	 *
	 * A batch without defaults or an initializer still supports bulk placement.
	 * Passing zero columns lets the registry publish a page of zeroed rows at once.
	 */
	static readonly #emptyColumns: readonly [] = [];

	/**
	 * First member or position of the active range.
	 */
	public first = -1n;
	/**
	 * Number of entries in the active range.
	 */
	public count = 0;
	/**
	 * @private
	 *
	 * Ordered component set shared by the spawned entities.
	 */
	#shape?: SpawnDefinition;
	/**
	 * @private
	 *
	 * Layout describing columns and their order.
	 */
	#layout?: SpawnLayout;
	/**
	 * @private
	 *
	 * Owned allocation retained for future compatible batches.
	 */
	#storage?: SpawnStorage;
	/**
	 * @private
	 *
	 * Reusable tuple for reading a staged row back in shape order.
	 */
	readonly #values: ComponentEditValue[] = [];
	/**
	 * @private
	 *
	 * Reusable initializer argument list containing component views and an optional row index.
	 */
	readonly #args: (ComponentEditValue | number)[] = [];

	/**
	 * Exposes the common shape of all rows in this batch.
	 *
	 * @returns The spawn definition shared by the rows.
	 */
	public get shape(): SpawnDefinition {
		return this.#shape!;
	}

	/**
	 * Reports whether this batch carries staged initializer data.
	 *
	 * @returns True when the batch has a data layout.
	 */
	public get initialized(): boolean {
		return this.#layout !== undefined;
	}

	/**
	 * Measures the bytes of initialized column data required by the live rows.
	 *
	 * @returns Encoded size of the row data in bytes.
	 */
	public get byteLength(): number {
		return this.count * (this.#layout?.stride ?? 0);
	}

	/**
	 * Exposes the staged columns aligned with the shape's components.
	 *
	 * @returns Initialized columns, or an empty list when the destination rows already have the required zero values.
	 */
	public get columns(): readonly (Column<DataComponent> | undefined)[] {
		return this.byteLength > 0 ? this.#storage!.columns : SpawnBatch.#emptyColumns;
	}

	/**
	 * Prepares a batch for reuse with a new shape and temporary ID range.
	 *
	 * @param shape - Spawn definition used for all rows.
	 * @param first - First temporary ID in the range.
	 * @param layout - Optional staging layout for initialized rows.
	 */
	public reset(shape: SpawnDefinition, first: EntityId, layout?: SpawnLayout): void {
		this.#shape = shape;
		this.first = first;
		this.#layout = layout;
		this.count = 0;
	}

	/**
	 * Appends rows and captures their initial values in staged columns.
	 *
	 * @param count - Number of rows to append.
	 * @param initialize - Optional callback that writes to row views.
	 * @param bulk - Whether the initializer receives the zero-based batch index.
	 * @param selection - Prevalidated view offsets, or all writable columns for a component list.
	 */
	public append(count: number, initialize?: Initializer, bulk = false, selection?: readonly number[]): void {
		const layout = this.#layout;
		if (!layout) {
			this.count += count;
			return;
		}

		const { columns } = this.#ensureCapacity(this.count + count, layout);
		const defaults = this.shape.defaults;
		const end = this.count + count;
		for (let i = 0, length = layout.indices.length; i < length; i++) {
			const index = layout.indices[i];
			const column = columns[index]!;
			if (count === 1) {
				column.zero(this.count);
			} else {
				column.clear(this.count, count);
			}
			const data = defaults?.[index];
			if (data) {
				if (column instanceof SoAColumn && count > 1) {
					fillDefaults(column, data, this.count, end);
				} else {
					for (let row = this.count; row < end; row++) {
						column.set(row, data);
					}
				}
			}
		}

		if (!initialize) {
			this.count = end;
			return;
		}

		const indices = selection ?? layout.indices;
		const size = indices.length;
		const arity = bulk ? size + 1 : size;
		if (this.#args.length !== arity) {
			this.#args.length = arity;
		}
		for (let i = 0; i < count; i++) {
			this.#bind(this.count, indices);
			if (bulk) {
				this.#args[size] = i;
			}
			initialize(...this.#args);
			this.count++;
		}
	}

	/**
	 * Reads the initialized data for one row in declaration order.
	 *
	 * @param index - Zero-based index within the staged batch.
	 * @returns The row values, or undefined when the batch has no initialized data.
	 */
	public read(index: number): readonly ComponentEditValue[] | undefined {
		const layout = this.#layout;
		if (!layout) {
			return;
		}

		this.#bind(index, layout.indices);
		return this.#values;
	}

	/**
	 * Measures the bytes needed to transmit the shape and initialized data.
	 *
	 * @returns Size of this batch's payload in bytes.
	 */
	public get packetBytes(): number {
		return definitionBytes(this.shape) + this.byteLength;
	}

	/**
	 * Writes the shape IDs and staged column bytes into the command packet.
	 *
	 * @param view - DataView over the packet header and payload.
	 * @param bytes - Byte view of the same packet buffer.
	 * @param offset - Starting byte offset of the batch.
	 * @param resolver - Component registry used to encode shape IDs.
	 */
	public encode(view: DataView, bytes: Uint8Array, offset: number, resolver: ComponentResolver): void {
		offset = encodeDefinition(view, offset, this.shape, this.byteLength, resolver);

		if (this.byteLength > 0) {
			const storage = this.#storage!;
			for (const { offset: start, stride } of storage.spans) {
				const length = this.count * stride;
				bytes.set(storage.bytes.subarray(start, start + length), offset);
				offset += length;
			}
		}
	}

	/**
	 * Restores a received batch and its optional initialized fields.
	 *
	 * @param view - Packet view carrying the encoded batch.
	 * @param offset - Starting byte offset of the batch.
	 * @param count - Number of encoded entities.
	 * @param componentCount - Number of encoded shape entries.
	 * @param resolver - Registry used to resolve the transmitted component IDs.
	 */
	public decode(view: DataView, offset: number, count: number, componentCount: number, resolver: ComponentResolver): void {
		const { shape, length, dataStart } = decodeDefinition(view, offset, componentCount, resolver);
		const layout = length > 0 ? new SpawnLayout(shape) : undefined;
		assert((layout?.stride ?? 0) * count === length, 'Worker spawn data does not match its layout');

		this.#shape = shape;
		this.#layout = layout;
		if (layout) {
			const storage = this.#ensureCapacity(count, layout);
			let start = view.byteOffset + dataStart;
			for (const { offset, stride } of storage.spans) {
				const bytes = count * stride;
				storage.bytes.set(new Uint8Array(view.buffer, start, bytes), offset);
				start += bytes;
			}
		}
		this.count = count;
	}

	/**
	 * Releases the shape and active staging references while retaining reusable allocation.
	 */
	public clear(): void {
		this.#layout = undefined;
		this.#shape = undefined;
		this.count = 0;
	}

	/**
	 * @private
	 *
	 * Grows staged storage when the requested row count exceeds its capacity.
	 *
	 * @param count - Number of rows that must fit.
	 * @param layout - Expected layout of the staged columns.
	 * @returns The backing storage available for the batch.
	 */
	#ensureCapacity(count: number, layout: SpawnLayout): SpawnStorage {
		assert(count * layout.stride <= MAX_COMMAND_BYTES, 'Spawn payload is too large');

		const previous = this.#storage;
		const compatible = previous?.layout.matches(layout);
		if (compatible && count <= previous!.capacity) {
			return previous!;
		}

		const capacity = compatible
			? Math.max(count, Math.min(previous!.capacity * 2, Math.floor(MAX_COMMAND_BYTES / Math.max(1, layout.stride))))
			: count;
		const storage = layout.allocate(capacity);
		if (this.count > 0) {
			assert(previous && compatible, 'Spawn layout changed while adding rows');
			for (const index of layout.indices) {
				storage.columns[index]!.copyFrom(0, previous.columns[index]!, 0, this.count);
			}
		}
		// Views retain the old arrays until rebound.
		this.#values.length = 0;
		this.#args.length = 0;
		this.#storage = storage;
		return storage;
	}

	/**
	 * @private
	 *
	 * Binds initializer arguments to one row of staged columns.
	 *
	 * @param row - Row to write.
	 * @param indices - Selected columns in callback order.
	 */
	#bind(row: number, indices: readonly number[]): void {
		const { columns } = this.#storage!;
		for (let i = 0, count = indices.length; i < count; i++) {
			const index = indices[i];
			const column = columns[index]!;
			const value = this.#values[index];
			if (value === undefined) {
				this.#values[index] = column.get(row) as ComponentEditValue;
			} else {
				column.getInto(row, value as never);
			}
			this.#args[i] = this.#values[index];
		}
	}
}
