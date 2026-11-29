import type { ComponentData, ComponentId, ComponentWriteData, DataComponent } from '../../../component';

/**
 * Layout entry for a data column within a table page.
 */
export type ColumnLayout = {
	/**
	 * World-local ID of the component.
	 */
	componentId: ComponentId;
	/**
	 * Component descriptor or the registered ID where supported.
	 */
	component: DataComponent;
	/**
	 * Starting byte offset within the backing buffer.
	 */
	byteOffset: number;
};

/**
 * Read-only column interface.
 */
export interface ReadonlyColumn {
	/**
	 * Returns a view for the row at the given index.
	 *
	 * @param index - Row whose data is requested.
	 * @param readonly - Whether the binding should expose a read-only view where supported.
	 * @returns The row value or view provided by this storage kind.
	 */
	get(index: number, readonly?: boolean): unknown;
	/**
	 * Writes the row view into an existing target object.
	 *
	 * @param index - Row to bind.
	 * @param target - Existing view to retarget to the row.
	 */
	getInto(index: number, target: unknown): void;
	/**
	 * Returns a batch view for the column.
	 *
	 * @param readonly - Whether the returned batch should expose read-only access.
	 * @param start - First row of the batch, defaulting to zero.
	 * @param count - Optional number of rows to include.
	 * @returns Column access for the selected row range.
	 */
	getBatch(readonly?: boolean, start?: number, count?: number): unknown;
}

/**
 * Column interface for data components.
 *
 * @typeParam T - Data component descriptor for the column rows.
 */
export interface Column<T extends DataComponent> {
	/**
	 * Component descriptor or the registered ID where supported.
	 */
	readonly component: T;

	/**
	 * Returns a view for the row at the given index.
	 *
	 * @param index - Row to bind.
	 * @param readonly - Whether to expose a read-only binding.
	 * @returns The component view for the row.
	 */
	get(index: number, readonly?: boolean): ComponentData<T>;
	/**
	 * Writes the row view into an existing target object.
	 *
	 * @param index - Row to bind.
	 * @param target - Existing component view to retarget.
	 */
	getInto(index: number, target: ComponentData<T>): void;
	/**
	 * Returns a batch view for the column.
	 *
	 * @param readonly - Whether to expose read-only access.
	 * @param start - First row of the selected range.
	 * @param count - Optional number of rows in the range.
	 * @returns Column data or a view covering the requested rows.
	 */
	getBatch(readonly?: boolean, start?: number, count?: number): unknown;
	/**
	 * Writes data into the row at the given index.
	 *
	 * @param index - Row to update.
	 * @param data - Partial component fields to write.
	 */
	set(index: number, data: ComponentWriteData<T>): void;
	/**
	 * Copies a row within the column.
	 *
	 * @param source - Row to read.
	 * @param target - Row to replace.
	 */
	copyWithin(source: number, target: number): void;
	/**
	 * Copies consecutive rows from another column.
	 *
	 * @param target - First destination row.
	 * @param source - Compatible column to copy from.
	 * @param index - First source row.
	 * @param count - Number of consecutive rows to copy. Defaults to one.
	 */
	copyFrom(target: number, source: Column<T>, index: number, count?: number): void;
	/**
	 * Clears the row at the given index.
	 *
	 * @param index - Row to reset to its empty storage values.
	 */
	zero(index: number): void;
	/**
	 * Clears a contiguous range of rows.
	 *
	 * @param start - First row to reset.
	 * @param count - Number of consecutive rows to reset.
	 */
	clear(start?: number, count?: number): void;
}
