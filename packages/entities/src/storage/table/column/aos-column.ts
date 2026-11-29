import type { DataFromSchema, Schema, SchemaViewAoS } from '@dark-star/schema';

import type { ComponentWriteData, DataComponentDescriptor } from '../../../component';

import type { Column } from './column';

/**
 * Column implementation for AoS components.
 *
 * @typeParam T - Schema describing the component fields.
 */
export class AoSColumn<T extends Schema> implements Column<DataComponentDescriptor<T>> {
	/**
	 * Data component descriptor for this column.
	 */
	public readonly component: DataComponentDescriptor<T>;

	/**
	 * @private
	 *
	 * DataView spanning the column storage region.
	 */
	#dataView: DataView;
	/**
	 * @private
	 *
	 * Internal mutable view reused for write operations.
	 */
	#internalViewInstance: SchemaViewAoS<T>;
	/**
	 * @private
	 *
	 * Byte view for fast copies and clears.
	 */
	#uint8View: Uint8Array;

	/**
	 * Creates an AoS column for the given buffer range.
	 *
	 * @param component - Data component descriptor.
	 * @param buffer - Page buffer that stores the column data.
	 * @param byteOffset - Byte offset into the buffer.
	 * @param capacity - Number of rows.
	 */
	constructor(component: DataComponentDescriptor<T>, buffer: ArrayBufferLike, byteOffset: number, capacity: number) {
	    const byteLength = component.bytes * capacity;

	    this.#dataView = new DataView(buffer, byteOffset, byteLength);
	    this.#internalViewInstance = component.createInstance(this.#dataView);
	    this.#uint8View = new Uint8Array(buffer, byteOffset, byteLength);
	    this.component = component;
	}

	/**
	 * Returns a row view for the given index.
	 *
	 * @param index - Row index within the column.
	 * @param readonly - When true, returns a readonly view.
	 * @returns Row view.
	 */
	public get(index: number, readonly: boolean = false): DataFromSchema<T> {
	    return readonly
	        ? this.component.createReadonlyInstance(this.#dataView, index * this.component.bytes)
	        : this.component.createInstance(this.#dataView, index * this.component.bytes);
	}

	/**
	 * Updates an existing view to point at the given index.
	 *
	 * @param index - Row index within the column.
	 * @param target - Target view to update.
	 * @returns void
	 */
	public getInto(index: number, target: SchemaViewAoS<T>): void {
	    target.__view = this.#dataView;
	    target.__offset = this.component.bytes * index;
	}

	/**
	 * Returns a view over the first row for batch-style access.
	 *
	 * @param readonly - When true, returns a readonly view.
	 * @returns Row view for index 0.
	 * @param start - First row in the returned AoS view.
	 * @param count - Optional number of rows covered by the view.
	 */
	public getBatch(readonly: boolean = false, start?: number, count?: number): SchemaViewAoS<T> {
		if (start === undefined) {
			return this.get(0, readonly) as SchemaViewAoS<T>;
		}

		const offset = start * this.component.bytes;
		const bytes = count === undefined ? this.#dataView.byteLength - offset : count * this.component.bytes;
		const view = new DataView(this.#dataView.buffer, this.#dataView.byteOffset + offset, bytes);
		return readonly ? this.component.createReadonlyInstance(view) : this.component.createInstance(view);
	}

	/**
	 * Writes the provided fields into the given row.
	 *
	 * @param index - Row index within the column.
	 * @param data - Partial data to write.
	 * @returns void
	 */
	public set(index: number, data: ComponentWriteData<DataComponentDescriptor<T>>): void {
	    this.#internalViewInstance.__offset = this.component.bytes * index;

	    for (const key in this.component.schema) {
	        const value = (data as any)[key] as any;

	        if (value !== undefined) {
	            this.#internalViewInstance[key] = value;
	        }
	    }
	}

	/**
	 * Copies a row within the column.
	 *
	 * @param source - Source row index.
	 * @param target - Target row index.
	 * @returns void
	 */
	public copyWithin(source: number, target: number): void {
	    if (source === target) {
	        return;
	    }

	    const bytes = this.component.bytes;
	    const offsetSource = source * bytes;
	    const offsetTarget = target * bytes;

	    this.#uint8View.copyWithin(offsetTarget, offsetSource, offsetSource + bytes);
	}

	/**
	 * Copies consecutive rows from another AoS column.
	 *
	 * @param target - Target row index.
	 * @param source - Source column to copy from.
	 * @param index - Source row index.
	 * @returns void
	 * @param count - Number of consecutive rows to copy. Defaults to one.
	 */
	public copyFrom(target: number, source: AoSColumn<T>, index: number, count: number = 1): void {
	    const bytes = this.component.bytes;
	    const sourceOffset = index * bytes;
	    const targetOffset = target * bytes;
	    
	    this.#uint8View.set(
	        source.#uint8View.subarray(sourceOffset, sourceOffset + bytes * count),
	        targetOffset
	    );
	}

	/**
	 * Clears a single row.
	 *
	 * @param index - Row index within the column.
	 * @returns void
	 */
	public zero(index: number): void {
	    const bytes = this.component.bytes;
	    const offset = bytes * index;

	    this.#uint8View.fill(0, offset, offset + bytes);
	}

	/**
	 * Clears a contiguous range of rows.
	 *
	 * @param start - Start row index.
	 * @param count - Number of rows to clear.
	 * @returns void
	 */
	public clear(start: number = 0, count?: number): void {
	    const bytes = this.component.bytes;
	    const from = start * bytes;
	    const to = count !== undefined
	        ? from + bytes * count
	        : this.#uint8View.byteLength;

	    if (from < to) {
	        this.#uint8View.fill(0, from, to);
	    }
	}
}

