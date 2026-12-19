import type {
	Component,
	ComponentId,
	EntityId,
	Query,
	ReadonlyTable,
	ReadonlyTablePage,
	RegistryView,
	RelationshipTerm,
	RowRange
} from '@dark-star/entities';
import { RelationshipQuery } from '@dark-star/entities';
import { assert } from '@dark-star/misc';

import { AccessType } from '../access';

import type { PageChanges, PagePredicate } from './page-changes';
import type { SelectedColumnData, SelectedDataTuple } from './types';

/**
 * @internal
 *
 * Acknowledges a standalone observation after its batch iterator is exhausted.
 *
 * @typeParam T - Batch yielded by the iterator.
 * @param iterator - Iterator over the selected page batches.
 * @param changes - Consumer receiving the completed observation.
 * @param observed - Captured world revision.
 * @returns An iterator that acknowledges successful completion.
 */
const observeBatches = <T>(iterator: Iterator<T>, changes: PageChanges, observed: number): Iterator<T> => ({
	next() {
		const next = iterator.next();
		if (next.done) {
			changes.complete(observed);
		}

		return next;
	},
	return() {
		return iterator.return?.() ?? { value: undefined, done: true };
	}
});

/**
 * @internal
 *
 * Optional mapping of table IDs to the pages available to an iteration.
 */
type PageSelection = ReadonlyMap<number, readonly ReadonlyTablePage[]>;
/**
 * @internal
 *
 * Resolves ordered selection indices for a matching table.
 *
 * @param table - Table whose column layout is needed.
 * @returns One column index per selection, with missing columns represented by an unavailable
 *   index.
 */
type ColumnLookup = (table: ReadonlyTable) => readonly number[];
/**
 * Count followed by the selected columns for one matching page or row range.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 * @typeParam TAll - Components required in every matching table.
 * @typeParam TSome - Components that are alternatives in the query filter.
 * @typeParam TNone - Components excluded by the query filter.
 */
export type QueryBatch<
	T extends readonly unknown[],
	TAll extends Component,
	TSome extends Component,
	TNone extends Component
> = [number, ...SelectedColumnData<T, TAll, TSome, TNone>];

/**
 * Iterator yielding query batches in matching table and page order.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 * @typeParam TAll - Components required in every matching table.
 * @typeParam TSome - Components that are alternatives in the query filter.
 * @typeParam TNone - Components excluded by the query filter.
 */
export type QueryBatchIterator<
	T extends readonly unknown[],
	TAll extends Component,
	TSome extends Component,
	TNone extends Component
> = Iterator<QueryBatch<T, TAll, TSome, TNone>>;

/**
 * @internal
 *
 * Extracts a relationship variable name without its dollar prefix and excludes the implicit
 * current entity.
 *
 * @typeParam T - Literal endpoint or variable to inspect.
 */
type BindingName<T> = T extends `$${infer Name}` ? Exclude<Name, 'this'> : never;
/**
 * @internal
 *
 * Union of user-supplied variable names in the relationship endpoints.
 *
 * @typeParam T - Relationship term from which to extract variable names.
 */
type NamesOf<T extends RelationshipTerm> = BindingName<T['source'] | T['target']>;
/**
 * @internal
 *
 * Distinguishes multiple possible variable names from a single name for binding syntax.
 *
 * @typeParam T - Candidate type whose members are tested.
 * @typeParam All - Original type retained while distributing over its members.
 */
type IsUnion<T, All = T> = T extends unknown ? [All] extends [T] ? false : true : never;

/**
 * Entity IDs keyed by the named variables used by the relationship terms.
 *
 * @typeParam T - Relationship term whose endpoints determine the accepted keys.
 */
export type QueryBindings<T extends RelationshipTerm> = Readonly<Partial<Record<NamesOf<T>, EntityId>>>;
/**
 * @internal
 *
 * Named bindings or a single entity ID when the query has only one named variable.
 *
 * @typeParam T - Relationship term whose variables determine the argument form.
 */
type BindingInput<T extends RelationshipTerm> = [NamesOf<T>] extends [never]
	? never
	: QueryBindings<T> | (IsUnion<NamesOf<T>> extends false ? EntityId : never);

/**
 * A bound sequence of pages or rows available for iteration.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 * @typeParam TAll - Components required in every matching table.
 * @typeParam TSome - Components that are alternatives in the query filter.
 * @typeParam TNone - Components excluded by the query filter.
 */
export interface QueryIteration<
	T extends readonly unknown[],
	TAll extends Component,
	TSome extends Component,
	TNone extends Component
> {
	/**
	 * Iterates matching rows in batches.
	 *
	 * @returns The iterator that yields counts and selected columns.
	 */
	[Symbol.iterator](): QueryBatchIterator<T, TAll, TSome, TNone>;
	/**
	 * Visits matching rows through selected data views.
	 *
	 * @param callback - Receives the selected views in declaration order.
	 */
	each(callback: (...row: SelectedDataTuple<T, TAll, TSome, TNone>) => void): void;
}

/**
 * @internal
 *
 * Selects the pages available for a table, using the supplied subset when present.
 *
 * @param table - Matching table.
 * @param selection - Optional page restriction keyed by table ID.
 * @returns The table's pages or its selected subset.
 */
const pagesOf = (table: ReadonlyTable, selection?: PageSelection): readonly ReadonlyTablePage[] | undefined =>
	selection ? selection.get(table.id) : table.pages;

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
const bindPageBatch = (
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
class QueryPageLookup<TBatch> {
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
		if (!page?.count ||
			(membershipRevision !== undefined && page.getChangeRevision(0) !== membershipRevision) ||
			(changes && !changes.matches(table, page))) {
			return undefined;
		}

		bindPageBatch(registry, page, getColumns(table), accessors, this.#batch);
		return this.#batch as TBatch;
	}
}

/**
 * @internal
 *
 * Visits a span of rows within one page and reuses component views.
 *
 * @typeParam TRow - Selected data views passed for one entity row.
 * @param page - Source page containing the physical columns and write revisions.
 * @param revision - Current registry write stamp, or zero when tracking is inactive.
 * @param start - First physical row to visit.
 * @param count - Number of rows in the span.
 * @param selected - Column indices in selector order.
 * @param accessors - Modes for obtaining each view.
 * @param row - Reusable tuple of row views.
 * @param callback - Invoked with the resolved data for each row.
 */
const eachPageRow = <TRow extends readonly unknown[]>(
	page: ReadonlyTablePage,
	revision: number,
	start: number,
	count: number,
	selected: readonly number[],
	accessors: readonly AccessType[],
	row: unknown[],
	callback: (...row: TRow) => void
): void => {
	const { columns } = page;
	for (let i = 0; i < row.length; i++) {
		const column = selected[i];
		const readonly = accessors[i] === AccessType.Read;
		if (revision && column > 0 && !readonly) {
			page.markChanged(column, revision);
		}

		row[i] = column < 0 ? undefined : columns[column].get(start, readonly);
	}

	for (let index = start, end = start + count; index < end; index++) {
		for (let i = 0; i < row.length; i++) {
			const column = selected[i];
			if (column >= 0) {
				columns[column].getInto(index, row[i]);
			}
		}
		callback(...(row as unknown as TRow));
	}
};

/**
 * @internal
 *
 * Visits the selected pages of matching tables and binds the selected columns per row.
 *
 * @typeParam TRow - Selected data views passed for one entity row.
 * @param registry - Registry supplying the assigned revision for writable borrows.
 * @param tables - Tables included in the current match set or operation.
 * @param getColumns - Function returning physical column indices for the selected layout.
 * @param accessors - Access modes or descriptors in selection order.
 * @param columnCount - Number of selected component columns.
 * @param selection - Filter or selected layout restricting the result.
 * @param callback - Function invoked with the resolved arguments for each matching item.
 * @param matches - Optional page revision predicate.
 */
const eachRow = <TRow extends readonly unknown[]>(
	registry: RegistryView,
	tables: readonly ReadonlyTable[],
	getColumns: ColumnLookup,
	accessors: readonly AccessType[],
	columnCount: number,
	selection: PageSelection | undefined,
	callback: (...row: TRow) => void,
	matches?: PagePredicate
): void => {
	const row = new Array<unknown>(columnCount);
	const tableCount = tables.length;
	for (let t = 0; t < tableCount; t++) {
		const table = tables[t];
		const pages = pagesOf(table, selection);
		if (!pages?.length) {
			continue;
		}

		const selected = getColumns(table);
		const pageCount = pages.length;
		for (let p = 0; p < pageCount; p++) {
			const page = pages[p];
			if (page.count > 0 && (!matches || matches(table, page))) {
				eachPageRow(page, registry.getWriteRevision(), 0, page.count, selected, accessors, row, callback);
			}
		}
	}
};

/**
 * @internal
 *
 * Yields each populated matching page as a batch of selected column views.
 *
 * @typeParam TBatch - Count and selected column views returned for a page or range.
 * @param registry - Registry supplying the assigned revision for writable borrows.
 * @param tables - Tables included in the current match set or operation.
 * @param getColumns - Function returning physical column indices for the selected layout.
 * @param accessors - Access modes or descriptors in selection order.
 * @param columnCount - Number of selected component columns.
 * @param selection - Filter or selected layout restricting the result.
 * @param matches - Optional page revision predicate.
 * @returns An iterator over page counts and columns in selection order.
 */
const batchIterator = <TBatch>(
	registry: RegistryView,
	tables: readonly ReadonlyTable[],
	getColumns: ColumnLookup,
	accessors: readonly AccessType[],
	columnCount: number,
	selection?: PageSelection,
	matches?: PagePredicate
): Iterator<TBatch> => {
	const batch = new Array<unknown>(columnCount + 1);
	const tableCount = tables.length;
	let pages: readonly ReadonlyTablePage[] | undefined;
	let table: ReadonlyTable;
	let selected: readonly number[];
	let tableIndex = 0;
	let pageIndex = 0;

	return {
		next(): IteratorResult<TBatch> {
			while (true) {
				while (pages && pageIndex < pages.length) {
					const page = pages[pageIndex++];
					const { count } = page;
					if (count === 0 || (matches && !matches(table, page))) {
						continue;
					}

					bindPageBatch(registry, page, selected, accessors, batch);
					return { value: batch as TBatch, done: false };
				}

				if (tableIndex >= tableCount) {
					return { value: undefined, done: true };
				}
				table = tables[tableIndex++];
				pages = pagesOf(table, selection);
				pageIndex = 0;
				if (pages?.length) {
					selected = getColumns(table);
				}
			}
		}
	};
};

/**
 * @internal
 *
 * Yields selected columns restricted to each relationship result range.
 *
 * @typeParam TBatch - Count and selected column views returned for a page or range.
 * @param registry - Registry supplying the assigned revision for writable borrows.
 * @param ranges - Matching row spans selected by the relationship plan.
 * @param getColumns - Function returning physical column indices for the selected layout.
 * @param accessors - Access modes or descriptors in selection order.
 * @param matches - Optional page revision predicate.
 * @returns The iterator over batches clipped to those spans.
 */
function* rangeIterator<TBatch>(
	registry: RegistryView,
	ranges: Iterable<RowRange>,
	getColumns: ColumnLookup,
	accessors: readonly AccessType[],
	matches?: PagePredicate
): IterableIterator<TBatch> {
	const batch = new Array<unknown>(accessors.length + 1);

	for (const { table, page, start, count } of ranges) {
		if (matches && !matches(table, page)) {
			continue;
		}

		const selected = getColumns(table);
		const fullPage = start === 0 && count === page.count;
		const revision = registry.getWriteRevision();
		batch[0] = count;

		for (let i = 0; i < accessors.length; i++) {
			const index = selected[i];
			if (index < 0) {
				batch[i + 1] = undefined;
				continue;
			}

			const column = page.columns[index];
			const readonly = accessors[i] === AccessType.Read;
			if (revision && index > 0 && !readonly) {
				page.markChanged(index, revision);
			}

			batch[i + 1] = fullPage ? column.getBatch(readonly) : column.getBatch(readonly, start, count);
		}

		yield batch as TBatch;
	}
}

/**
 * Resolved query over a registry and selected components.
 *
 * @remarks Use the iterator for column batches or each() for row views. A shard can restrict
 *   the result to specific tables and pages.
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 * @typeParam TAll - Components required in every matching table.
 * @typeParam TSome - Components that are alternatives in the query filter.
 * @typeParam TNone - Components excluded by the query filter.
 */
export class QueryResult<
	T extends readonly unknown[] = unknown[],
	TAll extends Component = never,
	TSome extends Component = never,
	TNone extends Component = never
> {
	/**
	 * Resolved query and its matching table state.
	 */
	public readonly query: Readonly<Query>;
	/**
	 * @internal
	 *
	 * Resolved revision filter shared with system dispatch.
	 */
	public readonly pageChanges?: PageChanges;
	/**
	 * Layout describing columns and their order.
	 */
	public readonly layout: readonly ComponentId[];

	/**
	 * @private
	 *
	 * Registry used to resolve world-local storage or component IDs.
	 */
	readonly #registry: RegistryView;
	/**
	 * @private
	 *
	 * Access modes or descriptors in selection order.
	 */
	readonly #accessors: readonly AccessType[];
	/**
	 * @private
	 *
	 * Page storage or the subset selected by this operation.
	 */
	readonly #pages?: PageSelection;
	/**
	 * @private
	 *
	 * Component columns in their layout order.
	 */
	readonly #columns: number[][] = [];
	/** Lazily initialized direct page lookup and reusable batch. */
	#pageLookup?: QueryPageLookup<QueryBatch<T, TAll, TSome, TNone>>;

	/**
	 * Binds the registry, live query handle, output layout, and optional page selection.
	 *
	 * @param registry - Registry used to resolve world-local storage or component IDs.
	 * @param query - Resolved query and its matching table state.
	 * @param layout - Selected component descriptors or IDs in output order.
	 * @param accessors - Access modes or descriptors in selection order.
	 * @param pages - Optional page subset for this result.
	 * @param changes - Optional page revision filter and consumer checkpoint.
	 */
	constructor(
		registry: RegistryView,
		query: Query,
		layout: readonly (Component | ComponentId)[],
		accessors: readonly AccessType[],
		pages?: PageSelection,
		changes?: PageChanges
	) {
		this.#registry = registry;
		this.query = query;
		this.layout = registry.resolveComponentIds(layout);
		this.#accessors = accessors;
		this.#pages = pages;
		this.pageChanges = changes;
	}

	/**
	 * Creates a result restricted to the supplied tables and optional pages.
	 *
	 * @param tables - Tables made available to the shard.
	 * @param pages - Optional per-table page restriction.
	 * @returns A query result with the same selected columns and a restricted match set.
	 */
	public createShard(tables: ReadonlyTable[], pages?: PageSelection): QueryResult<T, TAll, TSome, TNone> {
		const tableIds = new Set<number>();
		for (const table of tables) {
			tableIds.add(table.id);
		}

		const query: Query = { terms: this.query.terms, tables, tableIds, tableEpoch: tableIds.size };
		return new QueryResult(this.#registry, query, this.layout, this.#accessors, pages, this.pageChanges);
	}

	/**
	 * Creates a cursor whose table set can be retargeted by the executor.
	 *
	 * @returns A cursor sharing this result's layout and view access.
	 */
	public createCursor(): QueryCursor<T, TAll, TSome, TNone> {
		return new QueryCursor({
			base: this,
			registry: this.#registry,
			accessors: this.#accessors,
			getLayoutColumns: this.#getColumns
		});
	}

	/**
	 * @internal
	 *
	 * Adds relationship binding and traversal to the resolved query.
	 *
	 * @typeParam TRelationships - Relationship terms whose variables determine the binding type.
	 * @param terms - Relationship terms to apply to the matching rows.
	 * @returns A relationship-aware result using the same selected columns.
	 */
	public withRelationships<TRelationships extends RelationshipTerm>(
		terms: readonly TRelationships[]
	): RelationshipQueryResult<T, TAll, TSome, TNone, TRelationships> {
		return new RelationshipQueryResult(
			this.#registry,
			new RelationshipQuery(this.#registry, this.query, terms),
			this.#getColumns,
			this.#accessors,
			undefined,
			this.pageChanges
		);
	}

	/**
	 * Visits matching rows in query order.
	 *
	 * @param callback - Receives the selected views for one row. Copy values before retaining them
	 *   beyond the callback.
	 */
	public each(callback: (...row: SelectedDataTuple<T, TAll, TSome, TNone>) => void): void {
		const changes = this.pageChanges;
		const observed = changes?.capture();
		eachRow(this.#registry, this.query.tables, this.#getColumns, this.#accessors, this.layout.length, this.#pages, callback, changes?.predicate());
		if (observed) {
			changes!.complete(observed);
		}
	}

	/**
	 * Retrieves the selected column views for a specific matching ECS page.
	 *
	 * @remarks The returned tuple has the same layout as a batch from query
	 * iteration. It contains the active row count followed by the original
	 * component columns in selector order. Missing optional columns are
	 * undefined. The query reuses its tuple for subsequent page lookups.
	 * Consume it before another lookup and before structural changes.
	 *
	 * This method respects the query filter, change filter and any active
	 * shard restrictions. Writable columns are marked as potentially changed,
	 * just as when iterating a writable query. A direct lookup does not
	 * acknowledge a completed standalone change-filter observation.
	 *
	 * Use an expected membership revision when consuming physical row
	 * indices obtained from a revision-tracked source, such as a spatial index.
	 * Membership revisions are meaningful when tracking was enabled
	 * before the source recorded the page.
	 *
	 * @param tableId - World-local ID of the table.
	 * @param pageId - ID of the page within that table.
	 * @param membershipRevision - Optional expected row membership revision.
	 * @returns The reusable page batch, or undefined if the page is empty,
	 * unavailable, excluded by the query or has a different membership revision.
	 *
	 * @example
	 * ```ts
	 * const page = rows.getPage(tableId, pageId);
	 * if (page) {
	 * 	const [count, velocity] = page;
	 * 	for (let row = 0; row < count; row++) {
	 * 		velocity.x[row] += acceleration;
	 * 	}
	 * }
	 * ```
	 */
	public getPage(tableId: number, pageId: number, membershipRevision?: number): QueryBatch<T, TAll, TSome, TNone> | undefined {
		const lookup = this.#pageLookup ??= new QueryPageLookup<QueryBatch<T, TAll, TSome, TNone>>(this.layout.length);
		return lookup.get(
			this.query, this.#registry, this.#getColumns, this.#accessors, this.#pages,
			tableId, pageId, membershipRevision, this.pageChanges
		);
	}

	/**
	 * Yields counts and selected columns for populated pages.
	 *
	 * @returns An iterator over matching page batches.
	 */
	[Symbol.iterator](): QueryBatchIterator<T, TAll, TSome, TNone> {
		const changes = this.pageChanges;
		const observed = changes?.capture();
		const batches = batchIterator<QueryBatch<T, TAll, TSome, TNone>>(
			this.#registry, this.query.tables, this.#getColumns, this.#accessors, this.layout.length, this.#pages, changes?.predicate()
		);
		return observed ? observeBatches(batches, changes!, observed) : batches;
	}

	/**
	 * @private
	 *
	 * Caches the physical column indices for the selection in a table.
	 *
	 * @param table - Table whose layout is being resolved.
	 * @returns The cached indices in selection order.
	 */
	readonly #getColumns: ColumnLookup = (table) => {
		let selected = this.#columns[table.id];
		if (!selected) {
			selected = this.layout.map((id) => this.#registry.getComponentColumnIndex(id, table.id));
			this.#columns[table.id] = selected;
		}
		return selected;
	};
}

/**
 * A resolved selector that evaluates relationship constraints when iterated.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 * @typeParam TAll - Components required in every matching table.
 * @typeParam TSome - Components that are alternatives in the query filter.
 * @typeParam TNone - Components excluded by the query filter.
 * @typeParam TRelationships - Relationship terms whose bindings are carried by the query.
 */
export class RelationshipQueryResult<
	T extends readonly unknown[],
	TAll extends Component,
	TSome extends Component,
	TNone extends Component,
	TRelationships extends RelationshipTerm
> {
	/**
	 * @internal
	 *
	 * Revision filter used when planning pages or iterating unrestricted ranges.
	 */
	public readonly pageChanges?: PageChanges;
	/**
	 * @private
	 *
	 * Registry supplying the assigned revision for writable borrows.
	 */
	readonly #registry: RegistryView;
	/**
	 * @private
	 *
	 * Compiled relationship plan that binds variables and selects matching rows.
	 */
	readonly #plan: RelationshipQuery;
	/**
	 * @private
	 *
	 * Function returning physical column indices for the selected layout.
	 */
	readonly #getColumns: ColumnLookup;
	/**
	 * @private
	 *
	 * Access modes or descriptors in selection order.
	 */
	readonly #accessors: readonly AccessType[];
	/**
	 * @private
	 *
	 * Optional provider of the tables assigned to an executor shard.
	 *
	 * @returns Active tables assigned to the relationship shard.
	 */
	readonly #shardTables?: () => readonly ReadonlyTable[];

	/**
	 * Binds a relationship plan to the selected columns and optional worker shard.
	 *
	 * @param registry - Registry supplying the assigned revision for writable borrows.
	 * @param plan - Resolved relationship traversal and binding logic.
	 * @param getColumns - Function returning physical column indices for the selected layout.
	 * @param accessors - Access modes or descriptors in selection order.
	 * @param shardTables - Optional callback supplying the tables owned by this shard.
	 * @param changes - Revision filter for an unrestricted result.
	 */
	constructor(
		registry: RegistryView,
		plan: RelationshipQuery,
		getColumns: ColumnLookup,
		accessors: readonly AccessType[],
		shardTables?: () => readonly ReadonlyTable[],
		changes?: PageChanges
	) {
		this.#registry = registry;
		this.#plan = plan;
		this.#getColumns = getColumns;
		this.#accessors = accessors;
		this.#shardTables = shardTables;
		this.pageChanges = changes;
	}

	/**
	 * @internal
	 *
	 * Exposes the base table query used to plan sharding.
	 *
	 * @throws If called on a relationship shard.
	 * @returns The unrestricted query handle.
	 */
	public get query(): Readonly<Query> {
		assert(!this.#shardTables, 'Cannot access the full query from a relationship shard');

		return this.#plan.query;
	}

	/**
	 * @internal
	 *
	 * Reports whether the relationship plan can be partitioned by whole pages.
	 *
	 * @returns True for a plan whose results can be evaluated within its assigned pages.
	 */
	public get supportsPageSharding(): boolean {
		return this.#plan.wholePages;
	}

	/**
	 * @internal
	 *
	 * Creates a cursor and result for an executor-owned relationship shard.
	 *
	 * @throws If the plan cannot be sharded by whole pages or is already a shard.
	 * @returns The shard result and the method used to replace its active tables.
	 */
	public createShardCursor() {
		assert(this.supportsPageSharding && !this.#shardTables, 'Expected an unsharded whole-page relationship query');

		let tables: readonly ReadonlyTable[] = [];
		const result = new RelationshipQueryResult<T, TAll, TSome, TNone, TRelationships>(
			this.#registry, this.#plan, this.#getColumns, this.#accessors, () => tables
		);

		return {
			result,
			setTables(next: readonly ReadonlyTable[]): void {
				tables = next;
			}
		};
	}

	/**
	 * Binds relationship variables for one iteration over matching ranges.
	 *
	 * @param bindings - Entity IDs supplied for the relationship variables. Terms determine which
	 *   bindings are required.
	 * @returns A bound result that can be iterated as batches or rows.
	 */
	public iterate(bindings?: BindingInput<TRelationships>): QueryIteration<T, TAll, TSome, TNone> {
		const ranges = this.#plan.bind(bindings, this.#shardTables?.());
		const columns = this.#getColumns;
		const accessors = this.#accessors;
		const changes = this.pageChanges;
		const registry = this.#registry;

		return {
			[Symbol.iterator]: () => {
				const observed = changes?.capture();
				const batches = rangeIterator<QueryBatch<T, TAll, TSome, TNone>>(
					registry, ranges(), columns, accessors, changes?.predicate()
				);
				return observed ? observeBatches(batches, changes!, observed) : batches;
			},
			each(callback) {
				const observed = changes?.capture();
				const matches = changes?.predicate();
				const row = new Array<unknown>(accessors.length);
				for (const { table, page, start, count } of ranges()) {
					if (!matches || matches(table, page)) {
						eachPageRow(page, registry.getWriteRevision(), start, count, columns(table), accessors, row, callback);
					}
				}

				if (observed) {
					changes!.complete(observed);
				}
			}
		};
	}
}

/**
 * @internal
 *
 * Resolved query result accepted by the executor's page-shard planning.
 */
export type ShardableQuery = QueryResult | RelationshipQueryResult<any, any, any, any, RelationshipTerm>;

/**
 * @internal
 *
 * Checks whether a value is a resolved query usable by the shard runner.
 *
 * @param value - Candidate parameter value.
 * @returns True when the value exposes a supported query shape.
 */
export const isShardableQuery = (value: unknown): value is ShardableQuery =>
	value instanceof QueryResult || (value instanceof RelationshipQueryResult && value.supportsPageSharding);

/**
 * Resolved query state and column lookup used to construct a reusable cursor.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 * @typeParam TAll - Components required in every matching table.
 * @typeParam TSome - Components that are alternatives in the query filter.
 * @typeParam TNone - Components excluded by the query filter.
 */
export type QueryCursorOptions<
	T extends readonly unknown[],
	TAll extends Component,
	TSome extends Component,
	TNone extends Component
> = {
	/**
	 * The original descriptor or result that supplies the shared state.
	 */
	base: QueryResult<T, TAll, TSome, TNone>;
	/**
	 * Registry supplying the assigned revision for writable borrows.
	 */
	registry: RegistryView;
	/**
	 * Access modes or descriptors in selection order.
	 */
	accessors: readonly AccessType[];
	/**
	 * Maps selected components to the physical columns of a matching table.
	 */
	getLayoutColumns: ColumnLookup;
};

/**
 * A reusable view of the current tables and page selection for a query shard.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 * @typeParam TAll - Components required in every matching table.
 * @typeParam TSome - Components that are alternatives in the query filter.
 * @typeParam TNone - Components excluded by the query filter.
 */
export class QueryCursor<
	T extends readonly unknown[] = unknown[],
	TAll extends Component = never,
	TSome extends Component = never,
	TNone extends Component = never
> {
	/**
	 * Layout describing columns and their order.
	 */
	public readonly layout: readonly ComponentId[];
	/**
	 * @private
	 *
	 * Registry supplying the assigned revision for writable borrows.
	 */
	readonly #registry: RegistryView;
	/**
	 * @private
	 *
	 * Resolved query and its matching table state.
	 */
	readonly #query: Query;
	/**
	 * @private
	 *
	 * Access modes or descriptors in selection order.
	 */
	readonly #accessors: readonly AccessType[];
	/**
	 * @private
	 *
	 * Function returning physical column indices for the selected layout.
	 */
	readonly #getColumns: ColumnLookup;
	/**
	 * @private
	 *
	 * Page storage or the subset selected by this operation.
	 */
	#pages?: PageSelection;
	/** Lazily initialized lookup restricted to the cursor's current shard. */
	#pageLookup?: QueryPageLookup<QueryBatch<T, TAll, TSome, TNone>>;

	/**
	 * Initializes a cursor from the source query and its column mapping.
	 *
	 * @param options - Base result, registry, access modes, and lookup for selected columns.
	 */
	constructor({ base, registry, accessors, getLayoutColumns }: QueryCursorOptions<T, TAll, TSome, TNone>) {
		this.layout = base.layout;
		this.#registry = registry;
		this.#accessors = accessors;
		this.#getColumns = getLayoutColumns;
		this.#query = { terms: base.query.terms, tables: [], tableIds: new Set(), tableEpoch: 0 };
		this.setTables(base.query.tables);
	}

	/**
	 * Returns the current query state used by the cursor.
	 *
	 * @returns The current query and its selected table set.
	 */
	public get query(): Readonly<Query> {
		return this.#query;
	}

	/**
	 * Rebinds the cursor to a table or page subset.
	 *
	 * @param tables - Tables for the next invocation.
	 * @param pages - Optional page selection within those tables.
	 */
	public setTables(tables: readonly ReadonlyTable[], pages?: PageSelection): void {
		const query = this.#query;
		query.tables.length = 0;
		query.tableIds.clear();

		for (let i = 0; i < tables.length; i++) {
			const table = tables[i];
			query.tables.push(table);
			query.tableIds.add(table.id);
		}

		query.tableEpoch++;
		this.#pages = pages;
	}

	/**
	 * Visits rows within the cursor's current subset.
	 *
	 * @param callback - Receives each row's selected views in declaration order.
	 */
	public each(callback: (...row: SelectedDataTuple<T, TAll, TSome, TNone>) => void): void {
		eachRow(this.#registry, this.#query.tables, this.#getColumns, this.#accessors, this.layout.length, this.#pages, callback);
	}

	/**
	 * Retrieves the selected columns for a page within the cursor's active shard.
	 *
	 * @remarks Uses the same reusable batch and access semantics as
	 * {@link QueryResult.getPage}. Pages assigned to other shards are unavailable.
	 *
	 * @param tableId - World-local ID of the matching table.
	 * @param pageId - ID of the page in its original table.
	 * @param membershipRevision - Optional expected row membership revision.
	 * @returns The reusable page batch, or undefined if the page is unavailable,
	 * empty or its membership revision has changed.
	 */
	public getPage(tableId: number, pageId: number, membershipRevision?: number): QueryBatch<T, TAll, TSome, TNone> | undefined {
		const lookup = this.#pageLookup ??= new QueryPageLookup<QueryBatch<T, TAll, TSome, TNone>>(this.layout.length);
		return lookup.get(
			this.#query, this.#registry, this.#getColumns, this.#accessors, this.#pages,
			tableId, pageId, membershipRevision
		);
	}

	/**
	 * Iterates the cursor's current subset in batches.
	 *
	 * @returns The iterator over populated selected pages.
	 */
	[Symbol.iterator](): QueryBatchIterator<T, TAll, TSome, TNone> {
		return batchIterator(this.#registry, this.#query.tables, this.#getColumns, this.#accessors, this.layout.length, this.#pages);
	}
}
