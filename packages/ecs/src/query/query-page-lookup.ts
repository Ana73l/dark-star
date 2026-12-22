import type { Query, ReadonlyTable, ReadonlyTablePage, RegistryView } from '@dark-star/entities';

import { AccessType } from '../access';
import type { PageChanges } from './page-changes';

/**
 * @internal
 *
 * Optional mapping of table IDs to the pages available to an iteration.
 */
export type PageSelection = ReadonlyMap<number, readonly ReadonlyTablePage[]>;

/**
 * @internal
 *
 * Resolves ordered selection indices for a matching table.
 *
 * @param table - Table whose column layout is needed.
 * @returns One column index per selection, with missing columns represented by an unavailable
 *   index.
 */
export type ColumnLookup = (table: ReadonlyTable) => readonly number[];

/**
 * @internal
 *
 * Selects the pages available for a table, using the supplied subset when present.
 *
 * @param table - Matching table.
 * @param selection - Optional page restriction keyed by table ID.
 * @returns The table's pages or its selected subset.
 */
export const pagesOf = (
	table: ReadonlyTable,
	selection?: PageSelection
): readonly ReadonlyTablePage[] | undefined => (selection ? selection.get(table.id) : table.pages);

/**
 * @internal
 *
 * Binds the original page columns in selector order and records potential writes.
 *
 * @param registry - Registry providing the current write revision.
 * @param page - Populated page supplying the selected columns.
 * @param selected - Physical column indices in selector order.
 * @param accessors - Read or write access for each selected column.
 * @param batch - Reusable tuple receiving the active count and column views.
 */
export const bindPageBatch = (
	registry: RegistryView,
	page: ReadonlyTablePage,
	selected: readonly number[],
	accessors: readonly AccessType[],
	batch: unknown[]
): void => {
	const { count, columns } = page;
	const revision = registry.getWriteRevision();
	batch[0] = count;
	for (let i = 0; i < accessors.length; i++) {
		const column = selected[i];
		const readonly = accessors[i] === AccessType.Read;
		if (revision && column > 0 && !readonly) {
			page.markChanged(column, revision);
		}
		batch[i + 1] = column < 0 ? undefined : columns[column].getBatch(readonly);
	}
};

/**
 * @internal
 *
 * Resolves world-local page identities within a query's current table and page
 * selection. Allocated lazily by the first direct page lookup.
 *
 * @typeParam TBatch - Selected page count and column tuple.
 */
export class QueryPageLookup<TBatch> {
	/** Matching tables cached by ID until the query's table epoch changes. */
	readonly #tables = new Map<number, ReadonlyTable>();

	/** Epoch of the cached query table set. */
	#tableEpoch = -1;

	/** Reusable count and column tuple returned by each successful lookup. */
	readonly #batch: unknown[];

	/**
	 * Creates a reusable tuple with one slot per selected column.
	 *
	 * @param columnCount - Number of selected components.
	 */
	constructor(columnCount: number) {
		this.#batch = new Array(columnCount + 1);
	}

	/**
	 * Finds a populated page in the active query selection and binds its columns.
	 *
	 * @param query - Matching tables available to this query or shard.
	 * @param registry - Registry providing the current write revision.
	 * @param getColumns - Cached column mapping for a matching table.
	 * @param accessors - Declared access to the selected components.
	 * @param selection - Optional restriction to particular pages.
	 * @param tableId - World-local table ID.
	 * @param pageId - ID of the page within its table.
	 * @param membershipRevision - Optional expected revision of the page's row membership.
	 * @param changes - Optional change filter for the source query.
	 * @returns The reusable batch, or undefined when the page is unavailable or excluded.
	 */
	public get(
		query: Readonly<Query>,
		registry: RegistryView,
		getColumns: ColumnLookup,
		accessors: readonly AccessType[],
		selection: PageSelection | undefined,
		tableId: number,
		pageId: number,
		membershipRevision?: number,
		changes?: PageChanges
	): TBatch | undefined {
		if (this.#tableEpoch !== query.tableEpoch) {
			this.#tables.clear();
			for (const table of query.tables) {
				this.#tables.set(table.id, table);
			}
			this.#tableEpoch = query.tableEpoch;
		}

		const table = this.#tables.get(tableId);
		if (!table) {
			return undefined;
		}
		const pages = pagesOf(table, selection);
		if (!pages) {
			return undefined;
		}

		// Full tables index pages by ID. Shards retain a compact subset of pages.
		let page: ReadonlyTablePage | undefined = pages[pageId];
		if (page?.id !== pageId) {
			if (!selection && table === registry.getTable(tableId)) {
				return undefined;
			}
			page = undefined;
			for (const candidate of pages) {
				if (candidate?.id === pageId) {
					page = candidate;
					break;
				}
			}
		}
		if (
			!page?.count ||
			(membershipRevision !== undefined &&
				page.getChangeRevision(0) !== membershipRevision) ||
			(changes && !changes.matches(table, page))
		) {
			return undefined;
		}

		bindPageBatch(registry, page, getColumns(table), accessors, this.#batch);
		return this.#batch as TBatch;
	}
}
