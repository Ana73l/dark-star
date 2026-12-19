import { assert, QueryResult, QuerySelector } from '@dark-star/ecs';
import type { EntityId, ReadonlyTable, ReadonlyTablePage, RegistryView, SharedParameter } from '@dark-star/ecs';

import type { SpatialBatches, SpatialCategoryColumns, SpatialPage, SpatialPages } from './spatial-source';

/** @internal Adapts ordinary read-only query sources to revision-aware spatial pages. */
export const withSpatialPages = <TBounds>(source: SharedParameter<SpatialBatches<TBounds>>): SharedParameter<SpatialBatches<TBounds>> => {
	if (!(source instanceof QuerySelector)) {
		return source;
	}
	return {
		mainThreadOnly: false,
		conflictsWith: (other) => source.conflictsWith(other),
		resolve(world) {
			const rows = source.resolve(world) as SpatialBatches<TBounds>;
			// Change-filtered or relationship queries can select less than a whole page.
			if (!(rows instanceof QueryResult) || rows.pageChanges) {
				return rows;
			}
			let pages: QuerySpatialPages<TBounds> | undefined;
			return {
				get pages() {
					if (!pages) {
						world.revisions.enable();
						assert(world.revisions.current > 0, 'Access spatial pages on main before worker collection');
						pages = new QuerySpatialPages<TBounds>(rows, world.registry);
					}
					return pages;
				},
				[Symbol.iterator]: () => rows[Symbol.iterator]()
			};
		}
	};
};

/** Cached views of an ordinary whole-page ECS query. */
class QuerySpatialPages<TBounds> implements SpatialPages<TBounds> {
	readonly #views = new WeakMap<ReadonlyTablePage, SpatialPage<TBounds>>();
	readonly #columns = new Map<number, readonly [number, number]>();
	readonly #rows: QueryResult;
	readonly #registry: RegistryView;

	constructor(rows: QueryResult, registry: RegistryView) {
		this.#rows = rows;
		this.#registry = registry;
	}

	public *[Symbol.iterator](): IterableIterator<SpatialPage<TBounds>> {
		for (const table of this.#rows.query.tables) {
			for (const page of table.pages) {
				if (page && page.count > 0) {
					yield this.#view(table, page);
				}
			}
		}
	}

	public get(tableId: number, pageId: number): SpatialPage<TBounds> | undefined {
		if (!this.#rows.query.tableIds.has(tableId)) {
			return undefined;
		}
		const table = this.#registry.getTable(tableId);
		const page = table?.pages[pageId];
		return table && page && page.count > 0 ? this.#view(table, page) : undefined;
	}

	#view(table: ReadonlyTable, page: ReadonlyTablePage): SpatialPage<TBounds> {
		let view = this.#views.get(page);
		if (view) {
			return view;
		}
		let columns = this.#columns.get(table.id);
		if (!columns) {
			const [, bounds, category] = this.#rows.layout;
			columns = [
				this.#registry.getComponentColumnIndex(bounds, table.id),
				category === undefined ? -1 : this.#registry.getComponentColumnIndex(category, table.id)
			];
			this.#columns.set(table.id, columns);
		}
		const [bounds, category] = columns;
		assert(bounds >= 0, 'Spatial page is missing its bounds column');
		view = {
			tableId: table.id,
			pageId: page.id,
			get count() {
				return page.count;
			},
			entities: page.columns[0].getBatch(true) as ArrayLike<EntityId>,
			bounds: page.columns[bounds].getBatch(true) as TBounds,
			category: category < 0 ? undefined : page.columns[category].getBatch(true) as SpatialCategoryColumns,
			get membershipRevision() {
				return page.getChangeRevision(0);
			},
			get boundsRevision() {
				return page.getChangeRevision(bounds);
			},
			get categoryRevision() {
				return category < 0 ? undefined : page.getChangeRevision(category);
			}
		};
		this.#views.set(page, view);
		return view;
	}
}
