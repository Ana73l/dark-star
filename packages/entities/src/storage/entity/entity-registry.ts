import { assert } from '@dark-star/misc';

import { createId, getGeneration, getIndex, isAny, isWildcard } from '../../id';
import type { EntityId } from '../../id';
import type { TableId } from '../table/table';
import { TABLE_PAGE_ROW_BITS } from '../table/table-page';

import {
    ENTITY_GENERATION_MAX,
    ENTITY_GENERATION_START,
    ENTITY_INDEX_MAX,
    EntityIndexPage,
    ReadonlyEntityIndex,
    pageNumberFromIndex,
    slotFromIndex
} from './readonly-entity-index';

/**
 * Entity location record within tables.
 */
export type EntityRecord = {
    /**
     * ID of the table in the current registry.
     */
    tableId: TableId;
    /**
     * Storage page whose rows or buffer are being operated on.
     */
    page: number;
    /**
     * Zero-based row within the storage page.
     */
    row: number;
};

/**
 * @internal
 *
 * Options for entity id allocation and index pages.
 */
type EntityRegistryOptions = {
    /**
     * When true, index pages use {@link SharedArrayBuffer} when available.
     */
    useSharedBuffer?: boolean;
    /**
     * Callback invoked when a new index page is created.
     *
     * @param page - New index page after its registration with the index.
     */
    onPageCreated: (page: EntityIndexPage) => void;
    /**
     * Optional upper bound for id allocation (primarily for testing).
     */
    maxIndex?: number;
};

/**
 * @internal
 *
 * Packs a page number and row index into a single integer.
 *
 * @param pageNumber - Page number within the table.
 * @param row - Row index within the page.
 * @returns Packed page/row value.
 */
const packPageRow = (pageNumber: number, row: number): number => (pageNumber << TABLE_PAGE_ROW_BITS) | row;

/**
 * Extracts the page number from a packed location.
 *
 * @param packed - Packed page/row location value.
 * @returns Page number.
 */
export const pageOf = (packed: number): number => packed >>> TABLE_PAGE_ROW_BITS;
/**
 * Extracts the row index from a packed location.
 *
 * @param packed - Packed page/row location value.
 * @returns Row index.
 */
export const rowOf = (packed: number): number => packed & ((1 << TABLE_PAGE_ROW_BITS) - 1);

/**
 * Mutable entity registry that owns id allocation and location tracking.
 */
export class EntityRegistry extends ReadonlyEntityIndex {
    /**
     * @private
     *
     * Whether to allocate pages using {@link SharedArrayBuffer} when available.
     */
    #useSharedBuffer: boolean;
    /**
     * @private
     *
     * Pool of released entity ids available for reuse.
     */
    #freeIds: EntityId[] = [];
    /**
     * @private
     *
     * Next index to allocate when no free ids are available.
     */
    #nextEntityIndex: number = 0;
    /**
     * @private
     *
     * Upper bound for entity index allocation.
     */
    #maxEntityIndex: number;
    /**
     * @private
     *
     * Callback invoked when a new index page is created.
     *
     * @param page - Index page after allocation and registration.
     */
    #onPageCreated: (page: EntityIndexPage) => void;

    /**
     * Creates an entity registry.
     *
     * @param options - Allocation and page creation options.
     */
    constructor(options: EntityRegistryOptions) {
        super();
        const { useSharedBuffer = false, onPageCreated, maxIndex } = options;
        this.#useSharedBuffer = useSharedBuffer;
        this.#onPageCreated = onPageCreated;
        this.#maxEntityIndex = maxIndex ?? ENTITY_INDEX_MAX;
    }

    /**
     * Acquires a new entity id.
     *
     * @remarks
     * Released ids are reused with incremented generations.
     *
     * @returns New entity id.
     * @throws When the entity id space is exhausted.
     */
    public acquireId(): EntityId {
        if (this.#freeIds.length > 0) {
            const recycled = this.#freeIds.pop()!;
            const entityIndex = getIndex(recycled);
            const oldGeneration = getGeneration(recycled);
            const generation = oldGeneration === ENTITY_GENERATION_MAX ? ENTITY_GENERATION_START : oldGeneration + 1;

            return createId(entityIndex, generation);
        }

        if (this.#nextEntityIndex >= this.#maxEntityIndex) {
            assert(false, 'Entity index space exhausted');
        }

        return createId(++this.#nextEntityIndex, ENTITY_GENERATION_START);
    }

    /**
     * Releases an entity id for reuse.
     *
     * @param entityId - Entity id obtained from this registry.
     * @returns void
     */
    public releaseId(entityId: EntityId): void {
        this.#freeIds.push(entityId);
    }

	/**
	 * @internal
	 *
	 * Whether placing this id can skip index-page allocation and notification.
	 *
	 * @param id - Entity ID whose index page is needed for placement.
	 * @returns True when the index page already exists.
	 */
	public hasLocationPage(id: EntityId): boolean {
		return this.getPage(pageNumberFromIndex(getIndex(id))) !== undefined;
	}

    /**
     * Sets the location data for an entity from an entity record.
     *
     * @param entityId - Entity id obtained from this registry.
     * @param entityRecord - Record containing table/page/row.
     * @returns void
     */
    public set(entityId: EntityId, entityRecord: EntityRecord): void {
        this.setLocation(entityId, entityRecord.tableId, entityRecord.page, entityRecord.row);
    }

    /**
     * Sets the location data for an entity.
     *
     * @param entityId - Entity id obtained from this registry.
     * @param tableId - Table id assigned by the table registry.
     * @param pageNumber - Page number within the table.
     * @param row - Row index within the page.
     * @returns void
     */
    public setLocation(entityId: EntityId, tableId: TableId, pageNumber: number, row: number): void {
        const index = getIndex(entityId);
        const pageIndex = pageNumberFromIndex(index);
        const slot = slotFromIndex(index);

        const page = this.#ensurePage(pageIndex);
        page.tableIdsBySlot[slot] = tableId >>> 0;
        page.packedLocationBySlot[slot] = packPageRow(pageNumber, row);
        page.generationBySlot[slot] = getGeneration(entityId);
    }

	/**
	 * @internal
	 * Reads both location fields after validating the live entity once.
	 *
	 * @param entityId - Entity id to locate.
	 * @param location - Caller-owned scratch updated on success.
	 * @returns Whether the entity is live.
	 */
	public readLocation(entityId: EntityId, location: { tableId: TableId; packed: number }): boolean {
		if (isWildcard(entityId) || isAny(entityId)) {
			return false;
		}

		const index = getIndex(entityId);
		const page = this.getPage(pageNumberFromIndex(index));
		const slot = slotFromIndex(index);
		const tableId = page?.tableIdsBySlot[slot];
		if (!page || !tableId || page.generationBySlot[slot] !== getGeneration(entityId)) {
			return false;
		}

		location.tableId = tableId;
		location.packed = page.packedLocationBySlot[slot];
		return true;
	}

	/**
	 * @internal
	 * Updates the location of a live entity whose index page already exists.
	 *
	 * @param entityId - Live entity being moved.
	 * @param tableId - Destination table id.
	 * @param pageNumber - Destination page within the table.
	 * @param row - Destination row.
	 */
	public moveLocation(entityId: EntityId, tableId: TableId, pageNumber: number, row: number): void {
		const index = getIndex(entityId);
		const slot = slotFromIndex(index);
		const page = this.getPage(pageNumberFromIndex(index))!;
		page.tableIdsBySlot[slot] = tableId;
		page.packedLocationBySlot[slot] = packPageRow(pageNumber, row);
	}

    /**
     * Clears table and location data for an entity.
     *
     * @param entityId - Entity id obtained from this registry.
     * @returns void
     */
    public clearLocation(entityId: EntityId): void {
        const index = getIndex(entityId);
        const pageNumber = pageNumberFromIndex(index);
        const slot = slotFromIndex(index);

        const page = this.getPage(pageNumber);
        if (!page) {
            return;
        }

        page.tableIdsBySlot[slot] = 0;
        page.packedLocationBySlot[slot] = 0;
    }

    /**
     * @override
     *
     * Clears the registry, including free lists and pages.
     *
     * @returns void
     */
    public override dispose(): void {
        super.dispose();
        this.#freeIds.length = 0;
        this.#nextEntityIndex = 0;
    }

    /**
     * @private
     *
     * Ensures a page exists for the given page number.
     *
     * @param pageNumber - Page number within the index.
     * @returns Entity index page.
     */
    #ensurePage(pageNumber: number): EntityIndexPage {
        let page = this.getPage(pageNumber);

        if (!page) {
            page = EntityIndexPage.allocate(pageNumber, this.#useSharedBuffer);
            this.setPage(pageNumber, page);

            this.#onPageCreated(page);
        }

        return page;
    }
}
