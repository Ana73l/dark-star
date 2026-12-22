import { assert, QueryResult, QuerySelector } from '@dark-star/ecs';
import type {
	EntityId,
	Query,
	ReadonlyTable,
	ReadonlyTablePage,
	RegistryView,
	SharedParameter
} from '@dark-star/ecs';

import type {
	SpatialBatches,
	SpatialCategoryColumns,
	SpatialPage,
	SpatialPages
} from './spatial-source';

/** Adapts a read-only query to revision-aware spatial pages. */
export function withSpatialPages<TBounds>(
	source: SharedParameter<SpatialBatches<TBounds>>
): SharedParameter<SpatialBatches<TBounds>>;
/**
 * Projects a query's second selection into bounds without copying the rows.
 *
 * @remarks The projection runs once per cached page. Return views of the original
 * columns so edits remain visible and the source component's revision stays valid.
 * The iterable path applies the same projection once per batch.
 *
 * @param source - Select entity IDs, the source component and optionally category masks.
 * @param project - Maps the component columns to bounds columns.
 */
export function withSpatialPages<TSource, TBounds>(
	source: SharedParameter<SpatialBatches<TSource>>,
	project: (columns: TSource) => TBounds
): SharedParameter<SpatialBatches<TBounds>>;
export function withSpatialPages<TSource, TBounds>(
	source: SharedParameter<SpatialBatches<TSource>>,
	project?: (columns: TSource) => TBounds
): SharedParameter<SpatialBatches<TSource | TBounds>> {
	if (!project && !(source instanceof QuerySelector)) {
		return source;
	}
	return {
		mainThreadOnly: false,
		conflictsWith: (other) => source.conflictsWith(other),
		resolve(world) {
			const rows = source.resolve(world);
			const batches = project ? projectBatches(rows, project) : rows;
			// Change-filtered or relationship queries can select less than a whole page.
			if (!(rows instanceof QueryResult) || rows.pageChanges) {
				return batches;
			}
			let pages: QuerySpatialPages<TSource | TBounds> | undefined;
			return {
				get pages() {
					if (!pages) {
						world.revisions.enable();
						assert(
							world.revisions.current > 0,
							'Access spatial pages on main before worker collection'
						);
						pages = new QuerySpatialPages<TSource | TBounds>(rows.query, world.registry, (table) => {
							const [, bounds, category] = rows.layout;
							const column = world.registry.getComponentColumnIndex(bounds, table.id);
							const mask = category === undefined ? -1 : world.registry.getComponentColumnIndex(category, table.id);
							assert(column >= 0, 'Spatial page is missing its bounds column');
							const inputs = [column];
							return (page) => {
								const values = page.columns[column].getBatch(true) as TSource;
								return new QuerySpatialPage(table.id, page, inputs, mask, project ? project(values) : values);
							};
						});
					}
					return pages;
				},
				[Symbol.iterator]: () => batches[Symbol.iterator]()
			};
		}
	};
}

/** Keeps the ordinary iterable source consistent with its page views. */
const projectBatches = <TSource, TBounds>(
	rows: SpatialBatches<TSource>,
	project: (columns: TSource) => TBounds
): SpatialBatches<TBounds> => ({
	*[Symbol.iterator]() {
		for (const [count, entities, columns, categories] of rows) {
			yield [count, entities, project(columns), categories] as const;
		}
	}
});

/** @internal Projects a live page into a caller-owned buffer or allocates one on first use. */
export interface BoundsProjection<TBounds> {
	calculate(count: number, target?: TBounds): TBounds;
}

/**
 * @internal
 * One cached view per ECS page. Column bindings remain stable for the page's
 * lifetime, while the shared getters read live counts and revision stamps.
 */
export class QuerySpatialPage<TBounds> implements SpatialPage<TBounds> {
	/** Row count captured during the most recent enumeration of populated pages. */
	public layoutCount = 0;
	public readonly pageId: number;
	public readonly entities: ArrayLike<EntityId>;
	public readonly category?: SpatialCategoryColumns;

	constructor(
		public readonly tableId: number,
		public readonly page: ReadonlyTablePage,
		private readonly inputs: readonly number[],
		private readonly categoryColumn: number,
		private columns?: TBounds,
		public readonly projection?: BoundsProjection<TBounds>
	) {
		this.pageId = page.id;
		this.entities = page.columns[0].getBatch(true) as ArrayLike<EntityId>;
		if (categoryColumn >= 0) {
			this.category = page.columns[categoryColumn].getBatch(true) as SpatialCategoryColumns;
		}
	}

	/** Custom structures get stable, page-local columns. A collector can supply its own scratch space. */
	public get bounds(): TBounds {
		if (this.projection) {
			this.columns = this.projection.calculate(this.count, this.columns);
		}
		return this.columns!;
	}

	public get count(): number {
		return this.page.count;
	}

	public get membershipRevision(): number {
		return this.page.getChangeRevision(0);
	}

	public get boundsRevision(): number {
		const inputs = this.inputs;
		let revision = this.page.getChangeRevision(inputs[0]);
		for (let i = 1; i < inputs.length; i++) {
			revision = Math.max(revision, this.page.getChangeRevision(inputs[i]));
		}
		return revision;
	}

	public get categoryRevision(): number | undefined {
		return this.categoryColumn < 0
			? undefined
			: this.page.getChangeRevision(this.categoryColumn);
	}
}

/** @internal Creates a cached page view from a previously bound table. */
export type BindPage<TBounds> = (page: ReadonlyTablePage) => QuerySpatialPage<TBounds>;

/** @internal Cached views of a whole-page ECS query, bound once per matching table. */
export class QuerySpatialPages<TBounds> implements SpatialPages<TBounds> {
	readonly #views = new WeakMap<ReadonlyTablePage, QuerySpatialPage<TBounds>>();
	readonly #bindings = new Map<number, BindPage<TBounds> | null>();
	readonly #query: Readonly<Query>;
	readonly #registry: RegistryView;
	readonly #pages: QuerySpatialPage<TBounds>[] = [];
	readonly #tableVersions: number[] = [];
	#tableEpoch = -1;
	#layoutRevision = 0;

	constructor(
		query: Readonly<Query>,
		registry: RegistryView,
		private readonly bind: (table: ReadonlyTable) => BindPage<TBounds> | undefined
	) {
		this.#query = query;
		this.#registry = registry;
	}

	/** Refreshes the flattened page list only when table occupancy or matching tables change. */
	public get layoutRevision(): number {
		this.#refreshPages();
		return this.#layoutRevision;
	}

	/** Iterates the cached populated pages in source order. */
	public [Symbol.iterator](): IterableIterator<SpatialPage<TBounds>> {
		this.#refreshPages();
		return this.#pages[Symbol.iterator]();
	}

	public get(tableId: number, pageId: number): SpatialPage<TBounds> | undefined {
		if (!this.#query.tableIds.has(tableId)) {
			return undefined;
		}
		const table = this.#registry.getTable(tableId);
		const page = table?.pages[pageId];
		if (!table || !page?.count) {
			return undefined;
		}
		const bind = this.#binding(table);
		return bind ? this.#view(bind, page) : undefined;
	}

	#refreshPages(): void {
		const { tables, tableEpoch } = this.#query;
		const versions = this.#tableVersions;
		let changed = this.#tableEpoch !== tableEpoch;
		for (let i = 0; i < tables.length; i++) {
			const version = tables[i].occupancyVersion;
			if (versions[i] !== version) {
				versions[i] = version;
				changed = true;
			}
		}
		if (changed) {
			let index = 0;
			for (const table of tables) {
				let bind: BindPage<TBounds> | null | undefined;
				for (const page of table.pages) {
					const count = page?.count;
					if (page && count) {
						// Structural changes can leave empty intermediate archetypes.
						bind ??= this.#binding(table);
						if (!bind) {
							break;
						}
						if (this.#pages[index]?.page !== page) {
							this.#pages[index] = this.#view(bind, page);
						}
						this.#pages[index++].layoutCount = count;
					}
				}
			}
			this.#pages.length = index;
			versions.length = tables.length;
			this.#tableEpoch = tableEpoch;
			this.#layoutRevision++;
		}
	}

	#binding(table: ReadonlyTable): BindPage<TBounds> | null {
		let bind = this.#bindings.get(table.id);
		if (bind === undefined) {
			bind = this.bind(table) ?? null;
			this.#bindings.set(table.id, bind);
		}
		return bind;
	}

	#view(bind: BindPage<TBounds>, page: ReadonlyTablePage): QuerySpatialPage<TBounds> {
		let view = this.#views.get(page);
		if (!view) {
			view = bind(page);
			this.#views.set(page, view);
		}
		return view;
	}
}
