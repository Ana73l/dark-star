import { assert } from '@dark-star/misc';

import { EntityView } from '../../../component';
import type { ComponentWriteData, EntityComponent, EntityIds } from '../../../component';

import type { Column } from './column';

/**
 * Column for the built-in entity component.
 */
export class EntitiesColumn implements Column<EntityComponent> {
    /**
     * Entity component descriptor for this column.
     */
    public readonly component: EntityComponent;
    /**
     * Backing array containing entity ids.
     */
    public readonly entities: BigUint64Array;

    /**
     * Creates an entities column for the given buffer range.
     *
     * @param component - Entity component descriptor.
     * @param buffer - Page buffer that stores entity ids.
     * @param byteOffset - Byte offset into the buffer.
     * @param capacity - Number of rows.
     */
    constructor(component: EntityComponent, buffer: ArrayBufferLike, byteOffset: number, capacity: number) {
        this.component = component;
        this.entities = new BigUint64Array(buffer, byteOffset, capacity);
    }

    /**
     * Returns a view for the entity id at the given index.
     *
     * @param index - Row index within the column.
     * @param readonly - Ignored for entity columns.
     * @returns Entity view.
     */
    public get(index: number, readonly: boolean = false): EntityView {
        void readonly;
        return new EntityView(this.entities, index);
    }

    /**
     * Writes the column backing array into an existing view.
     *
     * @param index - Row index within the column.
     * @param target - Target view to update.
     * @returns void
     */
    public getInto(index: number, target: EntityView): void {
		EntityView.rebind(target, this.entities, index);
    }

    /**
     * Returns the underlying id array for batch access.
     *
     * @param _readonly - Ignored for entity columns.
     * @returns Backing id array.
     * @param start - First ID to include.
     * @param count - Optional number of consecutive IDs to include.
     */
    public getBatch(_readonly: boolean = false, start?: number, count?: number): EntityIds {
		return start === undefined ? this.entities : this.entities.subarray(start, count === undefined ? undefined : start + count);
    }

    /**
     * Rejects attempts to write entity IDs through the component API.
     *
     * @throws Always, since entity IDs are managed by the registry.
     * @param _index - Ignored row index because entity IDs are managed by the registry.
     * @param _data - Unsupported component payload for the Entity column.
     */
    public set(_index: number, _data: ComponentWriteData<EntityComponent>): void {
		assert(false, 'Entity IDs are read-only');
    }

    /**
     * Copies the entity id from source to target index.
     *
     * @param source - Source row index.
     * @param target - Target row index.
     * @returns void
     */
    public copyWithin(source: number, target: number): void {
        this.entities[target] = this.entities[source];
    }

    /**
     * Copies an entity id from another entities column.
     *
     * @param target - Target row index.
     * @param source - Source column to copy from.
     * @param index - Source row index.
     * @returns void
     * @param count - Number of consecutive IDs to copy. Defaults to one.
     */
	public copyFrom(target: number, source: Column<EntityComponent>, index: number, count: number = 1): void {
		const sourceColumn = source as EntitiesColumn;
		if (count === 1) {
			this.entities[target] = sourceColumn.entities[index];
		} else {
			this.entities.set(sourceColumn.entities.subarray(index, index + count), target);
		}
	}

    /**
     * Clears the entity id at the provided index.
     *
     * @param index - Row index within the column.
     * @returns void
     */
    public zero(index: number): void {
        this.entities[index] = 0n;
    }

    /**
     * Clears a range of entity ids.
     *
     * @param start - Start row index.
     * @param count - Number of rows to clear.
     * @returns void
     */
    public clear(start: number = 0, count?: number): void {
        const end = count !== undefined ? start + count : this.entities.length;
        if (start < end) {
            this.entities.fill(0n, start, end);
        }
    }
}
