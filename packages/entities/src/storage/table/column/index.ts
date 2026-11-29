import { isAoSComponent, isEntityComponent } from '../../../component';
import type { DataComponent } from '../../../component';

import { AoSColumn } from './aos-column';
import type { Column } from './column';
import { EntitiesColumn } from './entities-column';
import { SoAColumn } from './soa-column';
export type { ColumnLayout, Column, ReadonlyColumn } from './column';
export { AoSColumn } from './aos-column';
export { EntitiesColumn } from './entities-column';
export { SoAColumn } from './soa-column';

/**
 * Creates a column instance for the provided data component.
 *
 * @param component - Data component descriptor.
 * @param buffer - Page buffer that will back the column.
 * @param byteOffset - Byte offset to the column region within the buffer.
 * @param capacity - Number of rows for the column.
 * @returns Column instance.
 */
export const createColumn = (
    component: DataComponent,
    buffer: ArrayBufferLike,
    byteOffset: number,
    capacity: number
): Column<DataComponent> => {
    if (isEntityComponent(component)) {
        return new EntitiesColumn(component, buffer, byteOffset, capacity);
    }

    return isAoSComponent(component)
        ? new AoSColumn(component, buffer, byteOffset, capacity)
        : new SoAColumn(component, buffer, byteOffset, capacity);
};
