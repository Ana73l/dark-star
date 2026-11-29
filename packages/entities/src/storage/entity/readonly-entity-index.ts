import { assert, alignUp } from '@dark-star/misc';

import { createId, getGeneration, getIndex, isAny, isWildcard, NIL_ID } from '../../id';
import type { EntityId } from '../../id';
import { NIL_TABLE_ID } from '../table/table';
import type { TableId } from '../table/table';

/**
 * Number of slots tracked by a single entity index page.
 */
export const ENTITY_INDEX_SLOTS_PER_PAGE = 1 << 16;
/**
 * Mask for the slot index within a page.
 */
export const ENTITY_INDEX_SLOT_MASK = ENTITY_INDEX_SLOTS_PER_PAGE - 1;
/**
 * Shift used to derive a page number from an entity index.
 */
export const ENTITY_INDEX_PAGE_NUMBER_SHIFT = 16;
/**
 * Size of the entity index page header in bytes.
 */
export const ENTITY_INDEX_PAGE_HEADER_BYTE_LENGTH = 64;
/**
 * Header offset for the page number field.
 */
export const ENTITY_INDEX_HEADER_OFFSET_PAGE_NUMBER = 0x00;
/**
 * Header offset for the capacity field.
 */
export const ENTITY_INDEX_HEADER_OFFSET_CAPACITY = 0x02;
/**
 * Alignment for the table id array region.
 */
export const ENTITY_INDEX_TABLE_ID_ARRAY_ALIGNMENT = 4;
/**
 * Alignment for the generation array region.
 */
export const ENTITY_INDEX_GENERATION_ARRAY_ALIGNMENT = 2;
/**
 * Initial generation value for new entity ids.
 */
export const ENTITY_GENERATION_START = 0;
/**
 * Maximum generation value for entity ids.
 */
export const ENTITY_GENERATION_MAX = 0xffff;
/**
 * Maximum index value used for entity ids.
 */
export const ENTITY_INDEX_MAX = 0xffff_fffd;
/**
 * Page header size aligned to table id alignment.
 */
export const ENTITY_INDEX_HEADER_BYTE_LENGTH_ALIGNED = alignUp(
	ENTITY_INDEX_PAGE_HEADER_BYTE_LENGTH,
	ENTITY_INDEX_TABLE_ID_ARRAY_ALIGNMENT
);
/**
 * Byte offset of the table id array within a page.
 */
export const ENTITY_INDEX_TABLE_ID_BYTE_OFFSET = ENTITY_INDEX_HEADER_BYTE_LENGTH_ALIGNED;
/**
 * Byte offset of the packed location array within a page.
 */
export const ENTITY_INDEX_LOCATION_BYTE_OFFSET = ENTITY_INDEX_TABLE_ID_BYTE_OFFSET + 4 * ENTITY_INDEX_SLOTS_PER_PAGE;
/**
 * Byte offset of the generation array within a page.
 */
export const ENTITY_INDEX_GENERATION_BYTE_OFFSET = alignUp(
	ENTITY_INDEX_LOCATION_BYTE_OFFSET + 4 * ENTITY_INDEX_SLOTS_PER_PAGE,
	ENTITY_INDEX_GENERATION_ARRAY_ALIGNMENT
);
/**
 * Total byte length of a full entity index page.
 */
export const ENTITY_INDEX_PAGE_BYTE_LENGTH = ENTITY_INDEX_GENERATION_BYTE_OFFSET + 2 * ENTITY_INDEX_SLOTS_PER_PAGE;

/**
 * Returns the page number for a given entity index.
 *
 * @param index - Index portion of an entity id.
 * @returns Page number.
 */
export const pageNumberFromIndex = (index: number): number => {
	return index >>> ENTITY_INDEX_PAGE_NUMBER_SHIFT;
};

/**
 * Returns the slot number within a page for a given entity index.
 *
 * @param index - Index portion of an entity id.
 * @returns Slot index within the page.
 */
export const slotFromIndex = (index: number): number => {
	return index & ENTITY_INDEX_SLOT_MASK;
};

/**
 * Serialized entity index page wrapper.
 */
export class EntityIndexPage {
	/**
	 * Allocates a new entity index page.
	 *
	 * @param pageNumber - Page number to assign.
	 * @param useSharedBuffer - When true, uses SharedArrayBuffer.
	 * @returns Allocated page.
	 */
	static allocate(pageNumber: number, useSharedBuffer: boolean): EntityIndexPage {
	    const buffer = useSharedBuffer
	        ? new SharedArrayBuffer(ENTITY_INDEX_PAGE_BYTE_LENGTH)
	        : new ArrayBuffer(ENTITY_INDEX_PAGE_BYTE_LENGTH);
	    const dataView = new DataView(buffer);
	    dataView.setUint16(ENTITY_INDEX_HEADER_OFFSET_PAGE_NUMBER, pageNumber, true);
	    dataView.setUint16(ENTITY_INDEX_HEADER_OFFSET_CAPACITY, ENTITY_INDEX_SLOTS_PER_PAGE, true);

	    return new EntityIndexPage(buffer, dataView);
	}

	/**
	 * Creates a page view from an existing buffer.
	 *
	 * @param buffer - Buffer containing page data.
	 * @returns Page view.
	 * @throws When the buffer is too small or has an unexpected capacity.
	 */
	static fromBuffer(buffer: ArrayBufferLike): EntityIndexPage {
	    const byteLength = buffer.byteLength;
	    if (byteLength < ENTITY_INDEX_PAGE_BYTE_LENGTH) {
	        assert(false, `EntityIndexPage buffer too small: ${byteLength}`);
	    }

	    const dataView = new DataView(buffer);
	    const capacity = dataView.getUint16(ENTITY_INDEX_HEADER_OFFSET_CAPACITY, true);
	    const normalized = capacity === 0 ? ENTITY_INDEX_SLOTS_PER_PAGE : capacity;
	    if (normalized !== ENTITY_INDEX_SLOTS_PER_PAGE) {
	        assert(false, `EntityIndexPage capacity mismatch: ${capacity}`);
	    }

	    return new EntityIndexPage(buffer, dataView);
	}

	/**
	 * Backing buffer for the page.
	 */
	readonly buffer: ArrayBufferLike;
	/**
	 * DataView for the buffer.
	 */
	readonly dataView: DataView;
	/**
	 * Page number encoded in the header.
	 */
	readonly pageNumber: number;
	/**
	 * Table ids indexed by slot.
	 */
	readonly tableIdsBySlot: Uint32Array;
	/**
	 * Packed page/row locations indexed by slot.
	 */
	readonly packedLocationBySlot: Uint32Array;
	/**
	 * Generation values indexed by slot.
	 */
	readonly generationBySlot: Uint16Array;

	/**
	 * Wraps the provided buffer as an entity index page.
	 *
	 * @param buffer - Backing buffer containing the page data.
	 * @param dataView - DataView for the buffer.
	 */
	constructor(buffer: ArrayBufferLike, dataView: DataView = new DataView(buffer)) {
	    this.buffer = buffer;
	    this.dataView = dataView;
	    this.pageNumber = dataView.getUint16(ENTITY_INDEX_HEADER_OFFSET_PAGE_NUMBER, true);

	    this.tableIdsBySlot = new Uint32Array(buffer, ENTITY_INDEX_TABLE_ID_BYTE_OFFSET, ENTITY_INDEX_SLOTS_PER_PAGE);
	    this.packedLocationBySlot = new Uint32Array(
	        buffer,
	        ENTITY_INDEX_LOCATION_BYTE_OFFSET,
	        ENTITY_INDEX_SLOTS_PER_PAGE
	    );
	    this.generationBySlot = new Uint16Array(
	        buffer,
	        ENTITY_INDEX_GENERATION_BYTE_OFFSET,
	        ENTITY_INDEX_SLOTS_PER_PAGE
	    );
	}
}

/**
 * Read-only view over the entity index.
 */
export class ReadonlyEntityIndex implements Disposable {
	/**
	 * @private
	 *
	 * Indexed pages by page number.
	 */
	#pages: (EntityIndexPage | undefined)[] = [];

	/**
	 * Creates and registers a page from an existing buffer.
	 *
	 * @param buffer - Buffer containing the serialized page.
	 * @returns Entity index page.
	 */
	public createPage(buffer: ArrayBufferLike): EntityIndexPage {
	    const page = EntityIndexPage.fromBuffer(buffer);
	    this.setPage(page.pageNumber, page);
	    return page;
	}

	/**
	 * Visits the entity index pages already attached to this index.
	 *
	 * @param visit - Callback receiving each existing page.
	 */
	public forEachPage(visit: (page: EntityIndexPage) => void): void {
		for (const page of this.#pages) {
			if (page) {
				visit(page);
			}
		}
	}

	/**
	 * Resolves the live id for an index stored in a relationship pair.
	 *
	 * @param index - Index portion of the target ID encoded in the relationship pair.
	 * @returns The current ID with its live generation, or NIL_ID when the slot is empty.
	 */
	public resolveId(index: number): EntityId {
		const page = this.#pages[pageNumberFromIndex(index)];
		const slot = slotFromIndex(index);

		if (!page?.tableIdsBySlot[slot]) {
			return NIL_ID;
		}

		return createId(index, page.generationBySlot[slot]);
	}

	/**
	 * Returns the table id for an entity, or {@link NIL_TABLE_ID} if missing.
	 *
	 * @param entityId - Entity id to resolve.
	 * @returns Table id or {@link NIL_TABLE_ID}.
	 */
	public getTableId(entityId: EntityId): TableId {
	    if (isWildcard(entityId) || isAny(entityId)) {
	        return NIL_TABLE_ID;
	    }

	    const index = getIndex(entityId);
	    const pageNumber = pageNumberFromIndex(index);
	    const slot = slotFromIndex(index);
	    const page = this.#pages[pageNumber];

	    if (!page) {
	        return NIL_TABLE_ID;
	    }

	    if (page.generationBySlot[slot] !== getGeneration(entityId)) {
	        return NIL_TABLE_ID;
	    }

	    return page.tableIdsBySlot[slot] >>> 0;
	}

	/**
	 * Returns the packed location for an entity, or 0 if missing.
	 *
	 * @param entityId - Entity id to resolve.
	 * @returns Packed location or 0.
	 */
	public getPackedLocation(entityId: EntityId): number {
	    if (isWildcard(entityId) || isAny(entityId)) {
	        return 0;
	    }

	    const index = getIndex(entityId);
	    const pageNumber = pageNumberFromIndex(index);
	    const slot = slotFromIndex(index);
	    const page = this.#pages[pageNumber];

	    if (!page) {
	        return 0;
	    }

	    if (page.generationBySlot[slot] !== getGeneration(entityId)) {
	        return 0;
	    }

	    return page.packedLocationBySlot[slot] | 0;
	}

	/**
	 * Returns true when the entity exists in the index.
	 *
	 * @param entityId - Entity id to check.
	 * @returns True when the entity exists.
	 */
	public has(entityId: EntityId): boolean {
	    return this.getTableId(entityId) !== NIL_TABLE_ID;
	}

	/**
	 * Clears all pages from the index.
	 *
	 * @returns void
	 */
	public dispose(): void {
		this.#pages.length = 0;
	}

	/**
	 * Disposes the index using the `using` statement protocol.
	 *
	 * @returns void
	 */
	[Symbol.dispose](): void {
		this.dispose();
	}

	/**
	 * Returns a page by number when present.
	 *
	 * @param pageNumber - Page number within the index.
	 * @returns Page when present.
	 */
	protected getPage(pageNumber: number): EntityIndexPage | undefined {
	    return this.#pages[pageNumber];
	}

	/**
	 * Stores a page at the provided page number.
	 *
	 * @param pageNumber - Page number within the index.
	 * @param page - Page to store.
	 * @returns void
	 */
	protected setPage(pageNumber: number, page: EntityIndexPage): void {
	    this.#pages[pageNumber] = page;
	}
}
