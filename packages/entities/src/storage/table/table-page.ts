import { alignToCacheLine, assert } from '@dark-star/misc';
import { Entity } from '../../component';
import type { DataComponent } from '../../component';

import { createColumn, EntitiesColumn } from './column';
import type { Column, ColumnLayout, ReadonlyColumn } from './column';

/**
 * Default byte size for a table page buffer.
 */
export const TABLE_PAGE_BUFFER_SIZE = alignToCacheLine(16 * 1024);
/**
 * Size of the table page header in bytes.
 */
export const TABLE_PAGE_HEADER_SIZE = alignToCacheLine(8);

/**
 * @internal
 *
 * Bits needed for the largest row index. The entity ID column alone limits a
 * normal 16 KiB page to fewer than 2,048 rows.
 */
export const TABLE_PAGE_ROW_BITS = 11;

/**
 * @internal
 *
 * Number of page indices representable in a packed entity location.
 */
export const TABLE_PAGE_LIMIT = 2 ** (32 - TABLE_PAGE_ROW_BITS);

/**
 * @internal
 *
 * Byte offset of the page id field.
 */
const ID_OFFSET = 0;
/**
 * @internal
 *
 * Byte offset of the entity count field.
 */
const COUNT_OFFSET = 4;
/**
 * @internal
 *
 * Byte offset of the capacity field.
 */
const CAPACITY_OFFSET = 6;
/**
 * @internal
 *
 * Byte offset of the entity column region.
 */
const ENTITIES_OFFSET = TABLE_PAGE_HEADER_SIZE;

/**
 * @internal
 *
 * First byte available for inline revision slots, after the fixed header fields.
 */
const FIRST_INLINE_REVISION = 8;

/**
 * @internal
 *
 * Sizes a revision-enabled page, using spare header bytes when possible.
 *
 * @param byteSize - Size of the existing page layout.
 * @param columnCount - Column count including the entity column.
 * @returns Buffer size including the revision slots.
 */

export const trackedPageSize = (byteSize: number, columnCount: number): number => {
    const bytes = columnCount * Float64Array.BYTES_PER_ELEMENT;
    return FIRST_INLINE_REVISION + bytes <= ENTITIES_OFFSET ? byteSize : byteSize + bytes;
};

/**
 * Read-only view of a table page.
 *
 * @remarks
 * The `columns` array includes the entity column at index 0.
 */
export interface ReadonlyTablePage {
    /**
     * @internal
     *
     * Reads the last recorded revision for a column or for row membership.
     *
     * @param column - Physical column index, or zero for row membership.
     * @returns Revision of the last recorded write, or zero.
     */
    getChangeRevision(column: number): number;
    /**
     * @internal
     *
     * Stamps a potential write from the thread that owns the column.
     *
     * @param column - Physical column index, or zero for row membership.
     * @param revision - Revision assigned to the write.
     */
    markChanged(column: number, revision: number): void;
    /**
     * Identifier assigned by the owning registry.
     */
    readonly id: number;
    /**
     * Number of entries in the active range.
     */
    readonly count: number;
    /**
     * Component columns in their layout order.
     */
    readonly columns: readonly ReadonlyColumn[];
}

/**
 * Mutable table page containing entities and component columns.
 *
 * @remarks
 * The `columns` array includes the entity column at index 0.
 */
export class TablePage implements ReadonlyTablePage {
    /**
     * Creates a table page view for the provided buffer.
     *
     * @param buffer - Buffer allocated for the page.
     * @returns Table page instance.
     */
    public static create(buffer: ArrayBufferLike): TablePage {
        return new TablePage(buffer);
    }

    /**
     * Backing buffer for the page.
     */
    public readonly buffer: ArrayBufferLike;
    /**
     * DataView for the page buffer.
     */
    public readonly dataView: DataView;
    /**
     * Uint8 view over the page buffer.
     */
    public readonly uint8View: Uint8Array;
    /**
     * Whether this page is listed as available for row allocation.
     */
    public inFreeList: boolean = false;
    /**
     * Entity id column for this page.
     */
    public entities!: BigUint64Array;
    /**
     * Column instances for entity and component data.
     */
    public columns!: Column<DataComponent>[];
    /**
     * @private
     *
     * Byte offset of this page's first revision slot.
     */
    #revisionsOffset = 0;

    /**
     * Creates a table page view for the given buffer.
     *
     * @param buffer - Buffer allocated for the page.
     */
    constructor(buffer: ArrayBufferLike) {
        this.buffer = buffer;
        this.dataView = new DataView(buffer);
        this.uint8View = new Uint8Array(buffer);
    }

    /**
     * Returns the page id.
     *
     * @returns Page id.
     */
    get id(): number {
        return this.dataView.getUint32(ID_OFFSET, true);
    }

    /**
     * Sets the page id.
     *
     * @param newId - New page id.
     */
    set id(newId: number) {
        assert(Number.isInteger(newId) && newId >= 0 && newId < TABLE_PAGE_LIMIT, 'Invalid table page index');

        this.dataView.setUint32(ID_OFFSET, newId, true);
    }

    /**
     * Returns the number of entities in the page.
     *
     * @returns Entity count.
     */
    get count(): number {
        return this.dataView.getUint16(COUNT_OFFSET, true);
    }

    /**
     * Sets the number of entities in the page.
     *
     * @param newCount - New entity count.
     */
    set count(newCount: number) {
        this.dataView.setUint16(COUNT_OFFSET, newCount, true);
    }

    /**
     * Returns the configured page capacity.
     *
     * @returns Page capacity.
     */
    get capacity(): number {
        return this.dataView.getUint16(CAPACITY_OFFSET, true);
    }

    /**
     * Returns true when the page has no entities.
     *
     * @returns True when empty.
     */
    get empty(): boolean {
        return this.count === 0;
    }

    /**
     * Returns true when the page is full.
     *
     * @returns True when full.
     */
    get full(): boolean {
        return this.count === this.capacity;
    }

    /**
     * @private
     *
     * Sets the configured page capacity.
     *
     * @param newCapacity - New capacity in rows.
     */
    set #capacity(newCapacity: number) {
        this.dataView.setUint16(CAPACITY_OFFSET, newCapacity, true);
    }

    /**
     * @internal
     *
     * Reads the last write revision without allocating a separate view over the page.
     *
     * @param column - Index of the data column or zero for row membership.
     * @returns The stored revision or zero for a page without tracking metadata.
     */
    public getChangeRevision(column: number): number {
        return this.#revisionsOffset ? this.dataView.getFloat64(this.#revisionsOffset + column * 8, true) : 0;
    }

	/**
	 * @internal
	 *
	 * Records a potential write in the current stage or mutation phase.
	 *
	 * @param column - Index of the writable column or zero for row membership.
	 * @param revision - Revision assigned to this write. Zero skips stamping.
	 */
	public markChanged(column: number, revision: number): void {
		if (revision && this.#revisionsOffset) {
			this.dataView.setFloat64(this.#revisionsOffset + column * 8, revision, true);
		}
	}

	/**
	 * @internal
	 *
	 * Changes the active row count and stamps the change in row membership.
	 *
	 * @param count - Number of live rows after the change.
	 * @param revision - Revision assigned to this structural write.
	 */
	public setCount(count: number, revision: number): void {
		this.count = count;
		this.markChanged(0, revision);
	}

	/**
	 * Initializes the page header and column views.
	 *
	 * @param id - Page id assigned by the table.
	 * @param capacity - Number of entities the page can hold.
	 * @param columnLayout - Column layout for data components.
	 * @param trackChanges - Whether the buffer was allocated with revision slots.
	 * @returns void
	 */
	public initialize(id: number, capacity: number, columnLayout: readonly ColumnLayout[], trackChanges = false): void {
		assert(capacity <= 1 << TABLE_PAGE_ROW_BITS, 'Table page capacity exceeds the packed row limit');

		this.id = id;
		this.#capacity = capacity;

		const entityColumn = new EntitiesColumn(Entity, this.buffer, ENTITIES_OFFSET, capacity);

		this.entities = entityColumn.entities;
		this.columns = new Array(columnLayout.length + 1);
		this.columns[0] = entityColumn;

		if (trackChanges) {
			const length = this.columns.length;
			const bytes = length * Float64Array.BYTES_PER_ELEMENT;
			this.#revisionsOffset =
				FIRST_INLINE_REVISION + bytes <= ENTITIES_OFFSET
					? FIRST_INLINE_REVISION
					: this.buffer.byteLength - bytes;
		} else {
			this.#revisionsOffset = 0;
		}

		for (let i = 0; i < columnLayout.length; i++) {
			const { component, byteOffset } = columnLayout[i];
			this.columns[i + 1] = createColumn(component, this.buffer, byteOffset, capacity);
		}
	}

    /**
     * Clears all data in the page buffer.
     *
     * @returns void
     */
    public clear(): void {
        this.uint8View.fill(0);
    }
}
