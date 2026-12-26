import { assert, createHashFromFingerprint, seedForId, Observable } from '@dark-star/misc';
import type { Hash64 } from '@dark-star/misc';

import { getPairRelationIndex, isPair, NIL_ID } from '../../id';
import type { ComponentId } from '../../component';

import { ComponentRegistry } from '../component/component-registry';
import { TableComponentIndex } from '../component/component-index';
import { Table } from './table';
import type { TableId } from './table';
import { TABLE_PAGE_LIMIT } from './table-page';
import type { TablePage } from './table-page';
import { toSortedUniqueIds } from './type-utils';

/**
 * @internal
 *
 * Options for table registry allocation and events.
 */
type TableRegistryOptions = {
	/**
	 * When true, page allocations use {@link SharedArrayBuffer} when available.
	 */
	useSharedBuffer?: boolean;
	/**
	 * Whether new page buffers reserve revision slots.
	 */
	trackChanges?: boolean;
	/**
	 * Observer notified when a new table is created.
	 */
	onTableCreated: Pick<Observable<Table>, 'notify'>;
	/**
	 * Observer notified when a new table page is created.
	 */
	onTablePageCreated: Pick<Observable<[TableId, TablePage]>, 'notify'>;
};

/**
 * Registry for tables and their component mappings.
 */
export class TableRegistry extends TableComponentIndex implements Disposable {
	/**
	 * @private
	 *
	 * Component registry used to resolve component metadata.
	 */
	#componentRegistry: ComponentRegistry;
	/**
	 * @private
	 *
	 * Table id to table mapping.
	 */
	#tableIndex: Map<TableId, Table> = new Map();
	/**
	 * @private
	 *
	 * Type hash to table mapping.
	 */
	#tablesByTypeHash = new Map<Hash64, Table | Table[]>();
	/**
	 * @private
	 *
	 * Cached per-component seeds used to update table fingerprints.
	 */
	readonly #componentSeeds = new Map<ComponentId, Hash64>();
	/**
	 * @private
	 *
	 * Root table representing the empty component set.
	 */
	#rootTable: Table;
	/**
	 * @private
	 *
	 * Next table id to allocate.
	 */
	#nextTableId: number = 0;
	/**
	 * @private
	 *
	 * Whether to allocate pages using {@link SharedArrayBuffer} when available.
	 */
	#useSharedBuffer: boolean;
	/**
	 * @private
	 *
	 * Whether new pages reserve storage for write revisions.
	 */
	readonly #trackChanges: boolean;
	/**
	 * @private
	 *
	 * Observable notified when a new table is created.
	 */
	#onTableCreated: TableRegistryOptions['onTableCreated'];
	/**
	 * @private
	 *
	 * Observable notified when a new table page is created.
	 */
	#onTablePageCreated: TableRegistryOptions['onTablePageCreated'];
	/**
	 * @private
	 *
	 * Component id for the built-in entity component.
	 */
	#entityComponentId: ComponentId = NIL_ID;

	/**
	 * Creates a table registry.
	 *
	 * @param componentRegistry - Component registry used to resolve component metadata.
	 * @param options - Registry options and observers.
	 */
	constructor(componentRegistry: ComponentRegistry, options: TableRegistryOptions) {
		super();
		const { useSharedBuffer = false, trackChanges = false, onTableCreated, onTablePageCreated } = options;
		this.#componentRegistry = componentRegistry;
		this.#useSharedBuffer = useSharedBuffer;
		this.#trackChanges = trackChanges;
	    this.#onTableCreated = onTableCreated;
	    this.#onTablePageCreated = onTablePageCreated;

	    this.#rootTable = Table.create(++this.#nextTableId, new BigUint64Array(0), this.#componentRegistry);
	    this.#tableIndex.set(this.#rootTable.id, this.#rootTable);
	    this.#tablesByTypeHash.set(this.#rootTable.typeHash, this.#rootTable);
	}

	/**
	 * Returns a table by id when present.
	 *
	 * @param tableId - Table id from this registry.
	 * @returns Table or undefined when no table exists for the id.
	 */
	public getTable(tableId: TableId): Table | undefined {
	    return this.#tableIndex.get(tableId);
	}

	/**
	 * Returns a table by its type hash when present.
	 *
	 * @param typeHash - Type hash for a component set.
	 * @returns Table or undefined when no table matches the hash.
	 */
	public getTableByTypeHash(typeHash: Hash64): Table | undefined {
		const tables = this.#tablesByTypeHash.get(typeHash);
		return Array.isArray(tables) ? tables[0] : tables;
	}

	/**
	 * Returns true when the table contains the component id.
	 *
	 * @param componentId - Component id registered with this registry.
	 * @param tableId - Table id from this registry.
	 * @param table - Optional table instance.
	 * @returns True when the table contains the component.
	 */
	public override hasComponentInTable(componentId: ComponentId, tableId: TableId, table?: Table): boolean {
	    const resolvedTable = table ?? this.#tableIndex.get(tableId);
	    if (resolvedTable && !resolvedTable.bloom.mayHave(componentId)) {
	        return false;
	    }

	    return super.hasComponentInTable(componentId, tableId);
	}

	/**
	 * Returns a move plan mapping destination columns to source columns.
	 *
	 * @param source - Source table to move from.
	 * @param destination - Destination table to move to.
	 * @returns Move plan mapping destination column indices to source column indices.
	 */
	public getMovePlan(source: Table, destination: Table): Int32Array {
	    let movePlan = source.movePlans.get(destination.id);
	    if (movePlan) {
	        return movePlan;
	    }

	    const columnLayout = destination.columnLayout;
	    const componentIndex = this.componentIndex;
	    const mapped = new Int32Array(columnLayout.length);

	    for (let i = 0; i < columnLayout.length; i++) {
	        const componentId = columnLayout[i].componentId;
	        const sourceRecord = componentIndex.get(componentId)?.get(source.id);
	        mapped[i] = sourceRecord !== undefined ? sourceRecord : -1;
	    }

	    source.movePlans.set(destination.id, mapped);
	    movePlan = mapped;

	    return movePlan;
	}

	/**
	 * Registers the entity component id and updates existing tables.
	 *
	 * @param componentId - Entity component id assigned by the registry.
	 * @returns void
	 */
	public setEntityComponentId(componentId: ComponentId): void {
	    this.#entityComponentId = componentId;

	    const tableMap = this.ensureComponentEntry(componentId);
	    for (const table of this.#tableIndex.values()) {
	        table.bloom.add(componentId);
	        tableMap.set(table.id, 0);
	    }
	}

	/**
	 * Returns an existing non-full page or allocates a new page for a table.
	 *
	 * @param table - Table to allocate from.
	 * @returns Table page with available capacity.
	 */
	public findOrCreateAvailablePage(table: Table): TablePage {
	    const freePageIds = table.freePageIds;
	    while (freePageIds.length > 0) {
	        const pageId = freePageIds[freePageIds.length - 1];
	        const page = table.pages[pageId];
	        if (page && page.inFreeList && !page.full) {
	            return page;
	        }

	        freePageIds.pop();
	        if (page) {
	            page.inFreeList = false;
	        }
	    }

		const pageId = table.pages.length;
		assert(pageId < TABLE_PAGE_LIMIT, 'Archetype table page limit exceeded');

		const page = table.attachPage(pageId, this.#allocateTablePageBuffer(table), this.#trackChanges);
	    page.inFreeList = true;
	    freePageIds.push(page.id);

	    if (this.#onTablePageCreated) {
	        this.#onTablePageCreated.notify([table.id, page]);
	    }

	    return page;
	}

	/**
	 * Marks a page as used when it becomes full.
	 *
	 * @param table - Table owning the page.
	 * @param page - Page to update.
	 * @returns void
	 */
	public markPageUsed(table: Table, page: TablePage): void {
	    if (!page.inFreeList || !page.full) {
	        return;
	    }

	    const freePageIds = table.freePageIds;
	    if (freePageIds.length > 0 && freePageIds[freePageIds.length - 1] === page.id) {
	        freePageIds.pop();
	        page.inFreeList = false;
	    }
	}

	/**
	 * Marks a page as available for reuse.
	 *
	 * @param table - Table owning the page.
	 * @param page - Page to update.
	 * @returns void
	 */
	public markPageAvailable(table: Table, page: TablePage): void {
	    if (page.inFreeList) {
	        return;
	    }

	    page.inFreeList = true;
	    table.freePageIds.push(page.id);
	}

	/**
	 * Returns a table for a set of component ids, creating it if necessary.
	 *
	 * @remarks
	 * Component IDs can be unsorted and include duplicates or the implicit
	 * entity column. When several pairs belong to one exclusive relationship,
	 * only the last target in the supplied order becomes part of the type.
	 *
	 * @param componentIds - Component ids describing the desired table type.
	 * @returns Table instance.
	 */
	public getOrCreateTable(componentIds: ArrayLike<ComponentId>): Table {
		const walked = this.#walkType(componentIds);
		if (walked) {
			return walked;
		}

		let fingerprint = 0n;
		let count = 0;
		for (let i = 0; i < componentIds.length; i++) {
			const id = componentIds[i];
			if (id !== NIL_ID && id !== this.#entityComponentId) {
				fingerprint ^= this.#componentSeed(id);
				count++;
			}
		}

		const hash = createHashFromFingerprint(fingerprint, count);
		const existing = this.#findType(hash, componentIds, count);
		if (existing) {
			return existing;
		}

		const type = toSortedUniqueIds(this.#normalizeType(componentIds));
		if (type.length !== count) {
			return this.#getOrCreateTableFromSorted(type);
		}

		return this.#createTable(type, fingerprint, hash);
	}

	/**
	 * Returns a table that adds the given component to the source table.
	 *
	 * @remarks
	 * For an exclusive pair the destination replaces the old target directly.
	 * Cycle checks require a source entity and run when that entity moves.
	 *
	 * @param sourceTable - Source table from this registry.
	 * @param componentId - Component id to add.
	 * @returns Table instance.
	 */
	public tableWith(sourceTable: Table, componentId: ComponentId): Table {
		const edge = sourceTable.edges.get(componentId)?.add;
		if (edge) {
			return edge;
		}

		if (componentId === NIL_ID || componentId === this.#entityComponentId ||
			super.hasComponentInTable(componentId, sourceTable.id)) {
			return sourceTable;
		}

		if (this.#componentRegistry.getRelationshipSettings(componentId)?.isExclusive) {
			const index = this.#findPair(sourceTable.type, componentId, sourceTable.type.length);
			if (index >= 0) {
				// The relation sorts before the target, so its only pair keeps the same slot.
				const type = sourceTable.type.slice();
				type[index] = componentId;
				const destination = this.#getOrCreateTableFromSorted(type);

				// Removing the new target must never restore the previous one.
				sourceTable.addEdge(componentId, { add: destination, remove: undefined });

				return destination;
			}
		}

		const fingerprint = sourceTable.fingerprint ^ this.#componentSeed(componentId);
		const destination = this.#getOrCreateTableFromSorted(
			this.#insertComponentId(sourceTable.type, componentId), fingerprint
		);

		this.#linkTables(sourceTable, componentId, destination);

		return destination;
	}

	/**
	 * Returns a table that removes the given component from the source table.
	 *
	 * @param sourceTable - Source table from this registry.
	 * @param componentId - Component id to remove.
	 * @returns Table instance.
	 */
	public tableWithout(sourceTable: Table, componentId: ComponentId): Table {
		const edge = sourceTable.edges.get(componentId)?.remove;
		if (edge) {
			return edge;
		}

		if (!sourceTable.type.includes(componentId)) {
			return sourceTable;
		}

		const fingerprint = sourceTable.fingerprint ^ this.#componentSeed(componentId);
		const destination = this.#getOrCreateTableFromSorted(
			this.#removeComponentId(sourceTable.type, componentId), fingerprint
		);

		this.#linkTables(destination, componentId, sourceTable);

		return destination;
	}

	/**
	 * Clears all tables and component mappings.
	 *
	 * @remarks
	 * After disposal, the registry should be treated as unusable.
	 *
	 * @returns void
	 */
	public dispose(): void {
	    this.componentIndex.clear();
	    this.#tableIndex.clear();
	    this.#tablesByTypeHash.clear();
	    this.#componentSeeds.clear();

	    this.#rootTable.edges.clear();
	    this.#rootTable.pages.length = 0;
	    this.#rootTable.freePageIds.length = 0;
	    this.#rootTable.movePlans.clear();
	    this.#nextTableId = 0;
	    this.#entityComponentId = NIL_ID;
	}

	/**
	 * Disposes the table registry using the `using` statement protocol.
	 *
	 * @returns void
	 */
	[Symbol.dispose](): void {
		this.dispose();
	}

	/**
	 * @private
	 *
	 * Gets the stable hash seed for one component's contribution to a table fingerprint.
	 *
	 * @param id - Component ID represented by the seed.
	 * @returns The component's hash seed.
	 */
	#componentSeed(id: ComponentId): Hash64 {
		let seed = this.#componentSeeds.get(id);
		if (seed === undefined) {
			seed = seedForId(id);
			if (this.#componentRegistry.isRegisteredComponentId(id)) {
				this.#componentSeeds.set(id, seed);
			}
		}

		return seed;
	}

	/**
	 * @private
	 *
	 * Caches the forward addition and reverse removal edges for a component.
	 *
	 * @param source - Table without the component.
	 * @param componentId - Component added by the forward edge.
	 * @param destination - Table with the component.
	 */
	#linkTables(source: Table, componentId: ComponentId, destination: Table): void {
		const add = source.edges.get(componentId);
		if (add) {
			add.add = destination;
		} else {
			source.addEdge(componentId, { add: destination, remove: undefined });
		}

		const remove = destination.edges.get(componentId);
		if (remove) {
			remove.remove = source;
		} else {
			destination.addEdge(componentId, { add: undefined, remove: source });
		}
	}

	/**
	 * @private
	 *
	 * Follows cached add transitions from the root table for the requested component IDs.
	 *
	 * @param ids - Component IDs forming the requested shape.
	 * @returns The reached table, or undefined if a transition is missing.
	 */
	#walkType(ids: ArrayLike<ComponentId>): Table | undefined {
		let table = this.#rootTable;
		for (let i = 0; i < ids.length; i++) {
			const id = ids[i];
			if (id === NIL_ID || id === this.#entityComponentId) {
				continue;
			}

			const next = table.edges.get(id)?.add;
			if (!next) {
				return undefined;
			}

			table = next;
		}

		return table;
	}

	/**
	 * @private
	 *
	 * Resolves a sorted unique table type, creating it when required.
	 *
	 * @param type - Sorted component IDs forming the table type.
	 * @param fingerprint - Optional precomputed fingerprint of the component set.
	 * @returns The registered table for this type.
	 */
	#getOrCreateTableFromSorted(type: BigUint64Array, fingerprint?: Hash64): Table {
		const walked = this.#walkType(type);
		if (walked) {
			return walked;
		}

		if (fingerprint === undefined) {
			fingerprint = 0n;
			for (let i = 0; i < type.length; i++) {
				fingerprint ^= this.#componentSeed(type[i]);
			}
		}

		const hash = createHashFromFingerprint(fingerprint, type.length);
		return this.#findType(hash, type, type.length) ?? this.#createTable(type, fingerprint, hash);
	}

	/**
	 * @private
	 *
	 * Looks up a table candidate by hash and confirms its component membership.
	 *
	 * @param hash - Hash bucket for the requested shape.
	 * @param ids - Component IDs being matched.
	 * @param count - Expected number of components in the match.
	 * @param excluded - Optional ID omitted from the requested type.
	 * @returns The matching table, or undefined when the bucket has no match.
	 */
	#findType(hash: Hash64, ids: ArrayLike<ComponentId>, count: number, excluded = NIL_ID as ComponentId): Table | undefined {
		const entry = this.#tablesByTypeHash.get(hash);
		if (Array.isArray(entry)) {
			for (const table of entry) {
				if (this.#matchesType(table, ids, count, excluded)) {
					return table;
				}
			}
			return undefined;
		}

		return entry && this.#matchesType(entry, ids, count, excluded) ? entry : undefined;
	}

	/**
	 * @private
	 *
	 * Verifies that a hash candidate matches the requested component set.
	 *
	 * @param table - Table whose type, layout, or pages are used.
	 * @param ids - Requested component IDs.
	 * @param count - Expected count after excluding special entries.
	 * @param excluded - Optional component ID excluded from the comparison.
	 * @returns True if all required IDs match and the count agrees.
	 */
	#matchesType(table: Table, ids: ArrayLike<ComponentId>, count: number, excluded: ComponentId): boolean {
		const type = table.type;
		if (type.length !== count) {
			return false;
		}

		for (let i = 0; i < count; i++) {
			const id = type[i];
			if (id === excluded || !Array.prototype.includes.call(ids, id)) {
				return false;
			}
		}

		return true;
	}

	/**
	 * @private
	 *
	 * Registers a new table and notifies observers once indexing is complete.
	 *
	 * @param componentType - Sorted IDs that define the table.
	 * @param typeFingerprint - Fingerprint used to build transitions efficiently.
	 * @param typeHash - Hash used to index this component set.
	 * @returns The newly registered table.
	 */
	#createTable(componentType: BigUint64Array, typeFingerprint: Hash64, typeHash: Hash64): Table {
		const componentCount = componentType.length;

		const table = Table.create(
			++this.#nextTableId,
			componentType,
			this.#componentRegistry,
			typeFingerprint,
			typeHash,
			this.#trackChanges
		);
		if (this.#entityComponentId !== NIL_ID) {
			table.bloom.add(this.#entityComponentId);
		}
		const previous = this.#tablesByTypeHash.get(typeHash);
		if (Array.isArray(previous)) {
			previous.push(table);
		} else {
			this.#tablesByTypeHash.set(typeHash, previous ? [previous, table] : table);
		}
		this.#tableIndex.set(table.id, table);

		for (let i = 0; i < componentCount; i++) {
			const componentId = componentType[i];
			const neighborHash = createHashFromFingerprint(
				typeFingerprint ^ this.#componentSeed(componentId),
				componentCount - 1
			);
			const neighbor = this.#findType(neighborHash, componentType, componentCount - 1, componentId);

			if (!neighbor) {
				continue;
			}

			this.#linkTables(neighbor, componentId, table);
		}

		this.indexTable(table, this.#entityComponentId, table.bloom);

		this.#onTableCreated.notify(table);

		return table;
	}

	/**
	 * @private
	 *
	 * Inserts a component id into a sorted component list.
	 *
	 * @param type - Sorted component ids.
	 * @param componentId - Component id to insert.
	 * @returns New sorted component list.
	 */
	#insertComponentId(type: ArrayLike<ComponentId>, componentId: ComponentId): BigUint64Array {
	    const length = type.length;
	    const nextType = new BigUint64Array(length + 1);

	    let insertIndex = 0;
	    for (; insertIndex < length; insertIndex++) {
	        if (type[insertIndex] > componentId) {
	            break;
	        }
	    }

	    for (let i = 0; i < insertIndex; i++) {
	        nextType[i] = type[i];
	    }

	    nextType[insertIndex] = componentId;

	    for (let i = insertIndex; i < length; i++) {
	        nextType[i + 1] = type[i];
	    }

	    return nextType;
	}

	/**
	 * @private
	 *
	 * Removes a component id from a sorted component list.
	 *
	 * @param type - Sorted component ids.
	 * @param componentId - Component id to remove.
	 * @returns New sorted component list.
	 */
	#removeComponentId(type: ArrayLike<ComponentId>, componentId: ComponentId): BigUint64Array {
	    const length = type.length;
	    const nextType = new BigUint64Array(length - 1);
	    let nextIndex = 0;

	    for (let i = 0; i < length; i++) {
	        const current = type[i];
	        if (current === componentId) {
	            continue;
	        }

	        nextType[nextIndex] = current;
	        nextIndex++;
	    }

	    return nextType;
	}

	/**
	 * @private
	 *
	 * Finds an existing target of the same exclusive relationship.
	 *
	 * @param ids - Source table or the prefix of a proposed table type.
	 * @param pair - New pair whose relationship must have at most one target.
	 * @param count - Number of entries to search.
	 * @returns Index of the previous pair, or -1 for the first target.
	 */
	#findPair(ids: ArrayLike<ComponentId>, pair: ComponentId, count: number): number {
		const relation = getPairRelationIndex(pair);
		for (let i = 0; i < count; i++) {
			const id = ids[i];
			if (isPair(id) && getPairRelationIndex(id) === relation) {
				return i;
			}
		}

		return -1;
	}

	/**
	 * @private
	 *
	 * Keeps the last target of each exclusive relationship in input order,
	 * before sorting by numeric ID. The sort drops entries marked as NIL.
	 *
	 * @param ids - Combined components and pairs for creation or a bulk edit.
	 * @returns The original IDs unless an implicit entity column or superseded pair needs filtering.
	 */
	#normalizeType(ids: ArrayLike<ComponentId>): ArrayLike<ComponentId> {
		let filtered: ComponentId[] | undefined;
		const count = ids.length;
		for (let i = 0; i < count; i++) {
			const id = ids[i];
			if (id === this.#entityComponentId) {
				(filtered ??= Array.from(ids))[i] = NIL_ID;
			} else if (this.#componentRegistry.getRelationshipSettings(id)?.isExclusive) {
				const index = this.#findPair(filtered ?? ids, id, i);
				if (index >= 0) {
					(filtered ??= Array.from(ids))[index] = NIL_ID;
				}
			}
		}

		return filtered ?? ids;
	}

	/**
	 * @private
	 *
	 * Allocates a new page buffer for the given table.
	 *
	 * @param table - Table requiring a new page.
	 * @returns Allocated buffer.
	 */
	#allocateTablePageBuffer(table: Table): ArrayBufferLike {
	    const byteLength = table.pageBufferSize;
	    if (this.#useSharedBuffer) {
	        return new SharedArrayBuffer(byteLength);
	    }

	    return new ArrayBuffer(byteLength);
	}
}
