import { alignToCacheLine } from '@dark-star/misc';
import type { TypedArray } from '@dark-star/misc';
import type { DataFromSchema, Schema, SoAContainer, SchemaViewSoA } from '@dark-star/schema';

import type { ComponentWriteData, DataComponentDescriptor } from '../../../component';

import type { Column } from './column';

/**
 * @internal
 *
 * Field arrays used by the fast path for single numeric values per row.
 */
type NumericArrays = Record<string, Exclude<TypedArray, BigInt64Array | BigUint64Array>>;

/**
 * @internal
 *
 * Returns the zero value for a typed array.
 *
 * @param array - Typed array instance.
 * @returns Zero value for the array type.
 */
const zeroValueForArray = (array: TypedArray): number | bigint =>
	array instanceof BigInt64Array || array instanceof BigUint64Array ? 0n : 0;

/**
 * Column implementation for SoA components.
 *
 * @typeParam T - Schema describing the component fields.
 */
export class SoAColumn<T extends Schema> implements Column<DataComponentDescriptor<T>> {
	/**
	 * @private
	 *
	 * Whether every field is a single numeric value per row and can use direct array assignment.
	 */
	readonly #numericScalars: boolean;
	/**
	 * Data component descriptor for this column.
	 */
	public readonly component: DataComponentDescriptor<T>;
	/**
	 * Backing arrays for the column data.
	 */
	public readonly arrays: Readonly<SoAContainer<T>>;

	/**
	 * Creates an SoA column for the given buffer range.
	 *
	 * @param component - Data component descriptor.
	 * @param buffer - Page buffer that stores the column data.
	 * @param byteOffset - Byte offset into the buffer.
	 * @param capacity - Number of rows.
	 */
	constructor(component: DataComponentDescriptor<T>, buffer: ArrayBufferLike, byteOffset: number, capacity: number) {
	    const schema = component.schema;
	    const arrays: Partial<SoAContainer<T>> = {};
	    let offset = 0;
		let numericScalars = true;

	    for (const fieldName in schema) {
	        const field = schema[fieldName];
	        const stride = field.bytes / field.typedArray.BYTES_PER_ELEMENT;

	        const fieldStart = alignToCacheLine(byteOffset + offset) >>> 0;
	        offset = fieldStart - byteOffset;
	        // @ts-expect-error: TypedArray constructors accept SharedArrayBuffer
	        arrays[fieldName] = new field.typedArray(buffer, fieldStart, capacity * stride);

			if (stride !== 1 || zeroValueForArray(arrays[fieldName]) === 0n) {
				numericScalars = false;
			}

	        offset += arrays[fieldName].byteLength;
	    }

	    this.component = component;
	    this.arrays = arrays as SoAContainer<T>;
		this.#numericScalars = numericScalars;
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
	        ? this.component.createReadonlyInstance(this.arrays, index)
	        : this.component.createInstance(this.arrays, index);
	}

	/**
	 * Updates an existing view to point at the given index.
	 *
	 * @param index - Row index within the column.
	 * @param target - Target view to update.
	 * @returns void
	 */
	public getInto(index: number, target: SchemaViewSoA<T>): void {
	    target.__arrays = this.arrays;
	    target.__index = index;
	}

	/**
	 * Returns the underlying arrays for batch access.
	 *
	 * @returns Backing arrays.
	 * @param _readonly - Access preference. The storage returns the same underlying field arrays.
	 * @param start - First row to include in each field array.
	 * @param count - Optional number of consecutive rows to include.
	 */
	public getBatch(_readonly?: boolean, start?: number, count?: number): Readonly<SoAContainer<T>> {
		if (start === undefined) {
			return this.arrays;
		}

		const range: Partial<SoAContainer<T>> = {};
		for (const key in this.arrays) {
			const field = this.component.schema[key];
			const stride = field.bytes / field.typedArray.BYTES_PER_ELEMENT;
			const end = count === undefined ? undefined : (start + count) * stride;
			range[key] = this.arrays[key].subarray(start * stride, end) as SoAContainer<T>[typeof key];
		}

		return range as SoAContainer<T>;
	}

	/**
	 * Writes the provided fields into the given row.
	 *
	 * @param index - Row index within the column.
	 * @param data - Partial data to write.
	 * @returns void
	 */
	public set(index: number, data: ComponentWriteData<DataComponentDescriptor<T>>): void {
	    const arrays = this.arrays as Record<string, TypedArray>;
	    const schema = this.component.schema;

	    for (const fieldName in schema) {
	        const value = (data as any)[fieldName];

	        if (value === undefined) {
	            continue;
	        }

	        const field = schema[fieldName];
	        const array = arrays[fieldName];
	        const stride = field.bytes / field.typedArray.BYTES_PER_ELEMENT;

	        if (typeof value === 'string') {
	            if (stride === 1) {
	                const code = value.length > 0 ? value.charCodeAt(0) : 0;
	                array[index] = field.typedArray === Uint8Array ? code & 0xff : code;
	            } else {
	                const start = index * stride;
	                for (let i = 0; i < stride; i++) {
	                    const code = i < value.length ? value.charCodeAt(i) : 0;
	                    array[start + i] = field.typedArray === Uint8Array ? code & 0xff : code;
	                }
	            }
	        } else {
	            array[index] = value as any;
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

		if (this.#numericScalars) {
			const arrays = this.arrays as NumericArrays;
			for (const key in arrays) {
				const field = arrays[key];
				field[target] = field[source];
			}
			return;
		}

	    const arrays = this.arrays as Record<string, TypedArray>;
	    const schema = this.component.schema;

	    for (const fieldName in schema) {
	        const field = schema[fieldName];
	        const array = arrays[fieldName];
	        const stride = field.bytes / field.typedArray.BYTES_PER_ELEMENT;

	        if (stride === 1) {
	            array[target] = array[source] as any;
	        } else {
	            const sourceStart = source * stride;
	            const targetStart = target * stride;
	            array.copyWithin(targetStart, sourceStart, sourceStart + stride);
	        }
	    }
	}

	/**
	 * Copies consecutive rows from another SoA column.
	 *
	 * @param target - Target row index.
	 * @param source - Source column to copy from.
	 * @param index - Source row index.
	 * @returns void
	 * @param count - Number of consecutive rows to copy. Defaults to one.
	 */
	public copyFrom(target: number, source: SoAColumn<T>, index: number, count: number = 1): void {
		if (count !== 1) {
			for (const key in this.arrays) {
				const field = this.component.schema[key];
				const stride = field.bytes / field.typedArray.BYTES_PER_ELEMENT;
				const from = source.arrays[key].subarray(index * stride, (index + count) * stride);
				(this.arrays[key] as TypedArray).set(from as never, target * stride);
			}
			return;
		}

		if (this.#numericScalars) {
			const arrays = this.arrays as NumericArrays;
			const from = source.arrays as NumericArrays;
			for (const key in arrays) {
				arrays[key][target] = from[key][index];
			}
			return;
		}

	    const arrays = this.arrays;
	    const sourceArrays = source.arrays;
	    const schema = this.component.schema;

	    for (const fieldName in schema) {
	        const field = schema[fieldName];
	        const array = arrays[fieldName] as any;
	        const stride = field.bytes / field.typedArray.BYTES_PER_ELEMENT;

	        if (stride === 1) {
	            array[target] = (sourceArrays[fieldName] as any)[index];
	        } else {
	            const sourceStart = index * stride;
	            const targetStart = target * stride;
	            array.set((sourceArrays[fieldName] as any).subarray(sourceStart, sourceStart + stride), targetStart);
	        }
	    }
	}

	/**
	 * Clears a single row.
	 *
	 * @param index - Row index within the column.
	 * @returns void
	 */
	public zero(index: number): void {
		if (this.#numericScalars) {
			const arrays = this.arrays as NumericArrays;
			for (const key in arrays) {
				arrays[key][index] = 0;
			}
			return;
		}

	    const arrays = this.arrays as Record<string, TypedArray>;
	    const schema = this.component.schema;

	    for (const fieldName in schema) {
	        const field = schema[fieldName];
	        const array = arrays[fieldName] as any;
	        const stride = field.bytes / field.typedArray.BYTES_PER_ELEMENT;

	        const zero = zeroValueForArray(array);

	        if (stride === 1) {
	            array[index] = zero;
	        } else {
	            const start = index * stride;
	            array.fill(zero, start, start + stride);
	        }
	    }
	}

	/**
	 * Clears a contiguous range of rows.
	 *
	 * @param start - Start row index.
	 * @param count - Number of rows to clear.
	 * @returns void
	 */
	public clear(start: number = 0, count?: number): void {
		if (this.#numericScalars) {
			const arrays = this.arrays as NumericArrays;
			const end = count === undefined ? undefined : start + count;
			if (end !== undefined && !(start < end)) {
				return;
			}

			for (const key in arrays) {
				arrays[key].fill(0, start, end);
			}
			return;
		}

	    const arrays = this.arrays as Record<string, TypedArray>;
	    const schema = this.component.schema;

	    for (const fieldName in schema) {
	        const field = schema[fieldName];
	        const array = arrays[fieldName] as any;
	        const stride = field.bytes / field.typedArray.BYTES_PER_ELEMENT;
	        const startIndex = start * stride;
	        const endIndex = count !== undefined ? (start + count) * stride : array.length;

	        if (startIndex < endIndex) {
	            array.fill(zeroValueForArray(array), startIndex, endIndex);
	        }
	    }
	}
}
