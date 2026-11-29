import { DenseMapInt16 } from '@dark-star/misc';
import type { BloomFilter } from '@dark-star/misc';

import { ANY_ID, NIL_ID, WILDCARD_ID, createPair, getPairRelationIndex, getPairTargetIndex, isPair } from '../../id';
import type { ComponentId } from '../../component';

import type { ReadonlyTable, TableId } from '../table/table';

/**
 * Column index for a component within a table.
 */
export type TableRecord = number;
/**
 * Map of table id to column index for a component.
 */
export type TableMap = DenseMapInt16;

/**
 * Index of component ids to their table mappings.
 */
export type ComponentTableIndex = Map<ComponentId, TableMap>;

/**
 * @internal
 *
 * Pair pattern matching registered pairs with any relation or target.
 */
const ANY_PAIR = createPair(ANY_ID, ANY_ID);
/**
 * @internal
 *
 * Pair pattern matching registered pairs with wildcard relation and target.
 */
const WILDCARD_PAIR = createPair(WILDCARD_ID, WILDCARD_ID);

/**
 * Indexes component membership and column indices across registered tables.
 */
export abstract class TableComponentIndex {
	/**
	 * Maps each indexed component or pair pattern to table membership and column indices.
	 */
	protected readonly componentIndex: ComponentTableIndex = new Map();

	/**
	 * Gets the table and column index map for a component or pair pattern.
	 *
	 * @param componentId - World-local ID of the component.
	 * @returns The table map when the component is indexed.
	 */
	public getTablesForComponent(componentId: ComponentId): TableMap | undefined {
		return this.componentIndex.get(componentId);
	}

	/**
	 * Tests whether a table is indexed for the component or pair pattern.
	 *
	 * @param componentId - World-local ID of the component.
	 * @param tableId - ID of the table in the current registry.
	 * @param _table - Optional table instance supplied by callers that already resolved the ID.
	 * @returns True when the table has a matching component.
	 */
	public hasComponentInTable(componentId: ComponentId, tableId: TableId, _table?: ReadonlyTable): boolean {
		return this.componentIndex.get(componentId)?.has(tableId) ?? false;
	}

	/**
	 * Looks up the physical column for a data-bearing component.
	 *
	 * @param componentId - World-local ID of the component.
	 * @param tableId - ID of the table in the current registry.
	 * @returns The column index, or a negative value for absent or non-data components.
	 */
	public getComponentColumnIndex(componentId: ComponentId, tableId: TableId): number {
		return this.componentIndex.get(componentId)?.get(tableId) ?? -1;
	}

	/**
	 * Creates the component's table map if it has not been indexed yet.
	 *
	 * @param componentId - World-local ID of the component.
	 * @returns The mutable table map owned by the index.
	 */
	public ensureComponentEntry(componentId: ComponentId): TableMap {
		let tables = this.componentIndex.get(componentId);
		if (!tables) {
			tables = new DenseMapInt16();
			this.componentIndex.set(componentId, tables);
		}
		return tables;
	}

	/**
	 * Records a table's component membership, including its built-in entity column.
	 *
	 * @param table - Table whose type, layout, or pages are used.
	 * @param entityComponentId - World-local ID of the built-in Entity component.
	 * @param bloom - Optional bloom filter to update with its component and pair IDs.
	 */
	protected indexTable(table: ReadonlyTable, entityComponentId: ComponentId, bloom?: BloomFilter): void {
		const { id: tableId, columnLayout, type } = table;
		for (let i = 0; i < columnLayout.length; i++) {
			this.ensureComponentEntry(columnLayout[i].componentId).set(tableId, i + 1);
		}
		if (entityComponentId !== NIL_ID) {
			this.ensureComponentEntry(entityComponentId).set(tableId, 0);
		}
		for (const componentId of type) {
			if (!this.componentIndex.get(componentId)?.has(tableId)) {
				this.ensureComponentEntry(componentId).set(tableId, -1);
			}
		}

		let hasPair = false;
		for (const componentId of type) {
			if (!isPair(componentId)) {
				continue;
			}
			if (!hasPair) {
				this.#indexPair(WILDCARD_PAIR, tableId, bloom);
				this.#indexPair(ANY_PAIR, tableId, bloom);
				hasPair = true;
			}

			const relation = BigInt(getPairRelationIndex(componentId));
			const target = BigInt(getPairTargetIndex(componentId));
			this.#indexPair(createPair(relation, WILDCARD_ID), tableId, bloom);
			this.#indexPair(createPair(WILDCARD_ID, target), tableId, bloom);
			this.#indexPair(createPair(relation, ANY_ID), tableId, bloom);
			this.#indexPair(createPair(ANY_ID, target), tableId, bloom);
		}
	}

	/**
	 * @private
	 *
	 * Adds pair membership and wildcard entries for the pair's relation and target.
	 *
	 * @param id - Encoded relationship pair ID.
	 * @param tableId - ID of the table in the current registry.
	 * @param bloom - Optional bloom filter for the table.
	 */
	#indexPair(id: ComponentId, tableId: TableId, bloom?: BloomFilter): void {
		this.ensureComponentEntry(id).set(tableId, -1);
		bloom?.add(id);
	}
}
