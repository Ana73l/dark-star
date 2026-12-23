import { alignToCacheLine } from '@dark-star/misc';

import { isAoSComponent } from '../../component';
import type { ComponentId, DataComponent } from '../../component';

import { TABLE_PAGE_BUFFER_SIZE, TABLE_PAGE_HEADER_SIZE } from './table-page';
import type { ColumnLayout } from './column';

/**
 * @internal
 *
 * Byte size of the built-in entity id column.
 */
const ENTITY_BYTES = BigUint64Array.BYTES_PER_ELEMENT;

/** @internal The page header stores the row count and capacity as unsigned 16-bit integers. */
const MAX_PAGE_CAPACITY = 0xffff;

/**
 * @internal
 *
 * Computes the end offset for a page layout.
 *
 * @param components - Data components to store.
 * @param capacity - Number of entities per page.
 * @returns End offset in bytes.
 */
const calculateEndOffset = (components: DataComponent[], capacity: number): number => {
    let offset = TABLE_PAGE_HEADER_SIZE;

    offset = alignToCacheLine(offset);
    offset += ENTITY_BYTES * capacity;

    for (const component of components) {
        offset = alignToCacheLine(offset);

        if (isAoSComponent(component)) {
            offset += component.bytes * capacity;
        } else {
            for (const fieldName in component.schema) {
                const field = component.schema[fieldName];
                offset = alignToCacheLine(offset);
                offset += capacity * field.bytes;
            }
        }
    }

    return offset;
};

/**
 * Calculates the maximum page capacity for the given data components.
 *
 * @param components - Data components that will be stored in the table (tags excluded).
 * @returns Maximum entity capacity per page.
 */
export const calculateMaxPageCapacity = (components: DataComponent[]): number => {
    if (components.length === 0) {
        return Math.max(1, Math.floor((TABLE_PAGE_BUFFER_SIZE - TABLE_PAGE_HEADER_SIZE) / ENTITY_BYTES));
    }

    let low = 1;
	let high = MAX_PAGE_CAPACITY;
    let best = 1;

    while (low <= high) {
        const mid = (low + high) >>> 1;
        const end = calculateEndOffset(components, mid);

        if (end <= TABLE_PAGE_BUFFER_SIZE) {
            best = mid;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }

    return best;
};

/**
 * Calculates the buffer size for a table page with the given capacity.
 *
 * @param components - Data components that will be stored in the table (tags excluded).
 * @param capacity - Number of entities per page.
 * @returns Buffer size in bytes.
 */
export const calculatePageBufferSize = (components: DataComponent[], capacity: number): number => {
    return alignToCacheLine(calculateEndOffset(components, capacity));
};

/**
 * Builds the column layout for a table page.
 *
 * @param components - Component id and descriptor pairs.
 * @param capacity - Number of entities per page.
 * @returns Column layout entries.
 */
export const buildColumnLayout = (
    components: { componentId: ComponentId; component: DataComponent }[],
    capacity: number
): ColumnLayout[] => {
    const layout: ColumnLayout[] = [];
    let offset = TABLE_PAGE_HEADER_SIZE;

    offset = alignToCacheLine(offset);
    offset += ENTITY_BYTES * capacity;

    for (const dataComponent of components) {
        offset = alignToCacheLine(offset);
        layout.push({
            componentId: dataComponent.componentId,
            component: dataComponent.component,
            byteOffset: offset
        });

        if (isAoSComponent(dataComponent.component)) {
            offset += dataComponent.component.bytes * capacity;
        } else {
            for (const fieldName in dataComponent.component.schema) {
                const field = dataComponent.component.schema[fieldName];
                offset = alignToCacheLine(offset);
                offset += field.bytes * capacity;
            }
        }
    }

    return layout;
};
