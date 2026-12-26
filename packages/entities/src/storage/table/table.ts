import { assert, createHashFromFingerprint, getTypeFingerprint, BloomFilter } from '@dark-star/misc';
import type { Hash64 } from '@dark-star/misc';

import type { ComponentId, DataComponent } from '../../component';
import type { ComponentRegistry } from '../component/component-registry';

import { TABLE_PAGE_BUFFER_SIZE, TablePage, trackedPageSize } from './table-page';
import type { ReadonlyTablePage } from './table-page';
import type { ColumnLayout } from './column';
import { buildColumnLayout, calculateMaxPageCapacity, calculatePageBufferSize } from './layout';

/**
 * Identifier for a table.
 *
 * @remarks
 * Table ids are scoped to a registry instance.
 */
export type TableId = number;
/**
 * Component id list for a table type.
 *
 * @remarks
 * The list is sorted and contains unique component ids.
 */
export type TableType = BigUint64Array;

/**
 * Reserved table id that represents no table.
 */
export const NIL_TABLE_ID: 0 = 0 as const;

/**
 * Table graph edge for adding or removing a component.
 *
 * @remarks
 * `add` points to the table with the component added, `remove` points to
 * the table with the component removed.
 */
export type TableEdge = {
    /**
     * Target table reached by adding the component, when cached.
     */
    add: Table | undefined;
    /**
     * Target table reached by removing the component, when cached.
     */
    remove: Table | undefined;
};

/**
 * @internal
 *
 * Maximum column index supported by the table column index type.
 */
const MAX_COLUMN_INDEX = 0x7fff;
/**
 * @internal
 *
 * Maximum number of data columns supported in a table.
 */
const MAX_DATA_COLUMNS = MAX_COLUMN_INDEX - 1;

/**
 * Read-only view of a table and its pages.
 *
 * @remarks
 * `type` describes the component ids present in the table.
 */
export class ReadonlyTable {

    /**
     * Table id.
     */
    public readonly id: TableId;
    /**
     * Sorted component ids that define the table.
     */
    public readonly type: TableType;
    /**
     * Maximum number of entities per page.
     */
    public readonly pageCapacity: number;
    /**
     * Buffer size used for each page.
     */
    public readonly pageBufferSize: number;
    /**
     * Column layout for data components.
     */
    public readonly columnLayout: readonly ColumnLayout[];
    /**
     * Pages currently attached to the table.
     */
    public readonly pages: TablePage[] = [];
	/**
	 * @private
	 *
	 * Changes when page occupancy is updated, allowing cached shard row counts to be refreshed.
	 */
	#occupancyVersion = 0;

    /**
     * Creates a table view with the layout needed to attach or allocate pages.
     *
     * @param id - World-local identifier for the table.
     * @param type - Sorted component IDs belonging to the table.
     * @param columnLayout - Physical layout used to bind each page's column views.
     * @param pageCapacity - Maximum rows per storage page.
     * @param pageBufferSize - Expected backing buffer size for each page, in bytes.
     */
    constructor(
        id: TableId,
        type: TableType,
        columnLayout: readonly ColumnLayout[],
        pageCapacity: number,
        pageBufferSize: number
    ) {
        this.id = id;
        this.type = type;
        this.pageCapacity = pageCapacity;
        this.pageBufferSize = pageBufferSize;
        this.columnLayout = columnLayout;

        assert(this.columnLayout.length <= MAX_DATA_COLUMNS, 'Table has too many columns for int16 column indexing');
    }

	/**
	 * @internal
	 *
	 * Revision of page membership and row counts.
	 *
	 * @returns The version used to invalidate cached per-page row counts.
	 */
	public get occupancyVersion(): number {
		return this.#occupancyVersion;
	}

	/**
	 * @internal
	 *
	 * Records a storage update for cached query batches.
	 */
	public markOccupancyChanged(): void {
		this.#occupancyVersion++;
	}

    /**
     * Attaches a new page to the table using the provided buffer.
     *
     * @param pageId - Page id to assign.
     * @param buffer - Buffer for the page.
     * @param trackChanges - Whether the page layout includes revision slots.
     * @returns Attached table page.
     */
    public attachPage(pageId: number, buffer: ArrayBufferLike, trackChanges = false): TablePage {
        const page = TablePage.create(buffer);
        page.initialize(pageId, this.pageCapacity, this.columnLayout, trackChanges);
        this.pages[pageId] = page;
		this.markOccupancyChanged();
        return page;
    }
}

/**
 * Mutable table with adjacency and allocation metadata.
 */
export class Table extends ReadonlyTable {
    /**
     * Creates a new table instance.
     *
     * @param id - Table id assigned by the registry.
     * @param type - Table type (sorted component ids).
     * @param componentRegistry - Component registry used to resolve data components.
     * @param fingerprint - Precomputed fingerprint (optional).
     * @param typeHash - Precomputed type hash (optional).
     * @param trackChanges - Whether page layouts reserve revision slots.
     * @returns Table instance.
     */
    public static create(
        id: number,
        type: TableType,
        componentRegistry: ComponentRegistry,
        fingerprint?: Hash64,
        typeHash?: Hash64,
        trackChanges = false
    ): Table {
        return new Table(id, type, componentRegistry, fingerprint, typeHash, trackChanges);
    }

    /**
     * Fingerprint of the table type.
     */
    public readonly fingerprint: Hash64;
    /**
     * Hash of the table type.
     */
    public readonly typeHash: Hash64;
    /**
     * Adjacency edges for adding/removing single components.
     */
    public readonly edges: Map<ComponentId, TableEdge> = new Map();
    /**
     * Bloom filter populated with component ids present in the table.
     */
    public readonly bloom: BloomFilter;
    /**
     * Free page ids available for allocation.
     */
    public readonly freePageIds: number[] = [];
    /**
     * Component registry used to resolve data components.
     */
    public readonly componentRegistry: ComponentRegistry;
    /**
     * Cached move plans keyed by destination table id.
     */
    public readonly movePlans: Map<TableId, Int32Array> = new Map();
	/**
	 * @internal
	 *
	 * Outgoing pairs that require cycle checks when a row enters this table.
	 * All rows share the same targets, so only the table stores this list.
	 */
	public readonly acyclicPairs: readonly ComponentId[] | undefined;

    /**
     * Creates a table instance.
     *
     * @param id - Table id assigned by the registry.
     * @param type - Table type (sorted component ids).
     * @param componentRegistry - Component registry used to resolve data components.
     * @param fingerprint - Precomputed fingerprint (optional).
     * @param typeHash - Precomputed type hash (optional).
     * @param trackChanges - Whether page layouts reserve revision slots.
     */
    constructor(
        id: number,
        type: TableType,
        componentRegistry: ComponentRegistry,
        fingerprint?: Hash64,
        typeHash?: Hash64,
        trackChanges = false
    ) {
        const resolvedFingerprint = fingerprint ?? getTypeFingerprint(type);
        const resolvedTypeHash = typeHash ?? createHashFromFingerprint(resolvedFingerprint, type.length);

		const dataComponents: { componentId: ComponentId; component: DataComponent }[] = [];
		let acyclicPairs: ComponentId[] | undefined;
		let rowLimit = Infinity;
		for (const componentId of type) {
			const dataComponent = componentRegistry.getDataComponentById(componentId);
			if (dataComponent) {
				dataComponents.push({ componentId, component: dataComponent });
			}

			const settings = componentRegistry.getRelationshipSettings(componentId);
			if (settings?.isAcyclic) {
				(acyclicPairs ??= []).push(componentId);
			}
			if (componentRegistry.isSingleton(componentId)) {
				rowLimit = 1;
			} else if (settings?.maxPageCapacity !== undefined) {
				rowLimit = Math.min(rowLimit, settings.maxPageCapacity);
			}
		}

		dataComponents.sort(
			(a, b) => b.component.alignment - a.component.alignment || b.component.bytes - a.component.bytes
		);

		const descriptors = dataComponents.map(({ component }) => component);
		// Try a small explicit limit directly before searching for the largest layout.
		const limitedSize = rowLimit <= TABLE_PAGE_BUFFER_SIZE / BigUint64Array.BYTES_PER_ELEMENT
			? calculatePageBufferSize(descriptors, rowLimit)
			: Infinity;
		const fits = rowLimit === 1 || limitedSize <= TABLE_PAGE_BUFFER_SIZE;
		const pageCapacity = fits ? rowLimit : calculateMaxPageCapacity(descriptors);
		const pageBufferSize = fits ? limitedSize : TABLE_PAGE_BUFFER_SIZE;
		const columnLayout = buildColumnLayout(dataComponents, pageCapacity);
		const byteSize = trackChanges ? trackedPageSize(pageBufferSize, columnLayout.length + 1) : pageBufferSize;
		super(id, type, columnLayout, pageCapacity, byteSize);

		this.acyclicPairs = acyclicPairs;
		this.componentRegistry = componentRegistry;
		this.fingerprint = resolvedFingerprint;
		this.typeHash = resolvedTypeHash;
		this.bloom = new BloomFilter();

        for (const componentId of type) {
            this.bloom.add(componentId);
        }
    }

    /**
     * Adds an adjacency edge for a component if one does not exist.
     *
     * @param componentId - Component id that defines the edge.
     * @param edge - Edge mapping for add/remove.
     * @returns void
     */
    public addEdge(componentId: ComponentId, edge: TableEdge): void {
        if (this.edges.has(componentId)) {
            return;
        }

        this.edges.set(componentId, edge);
    }
}
